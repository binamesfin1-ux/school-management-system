import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import { useRoleFlags } from '../../../utils/portal';
import Icon from '../../../components/Icon';
import RowMenu from '../../../components/ui/RowMenu';
import Modal from '../../../components/ui/Modal';
import api from '../../../api';
import ExamDetailDrawer from './ExamDetailDrawer';
import ExamMonitor from './ExamMonitor';
import './examOversight.css';
import '../../pages.css';

function fmtDateTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

function fmtTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toDateTimeLocal(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function parseMonthKey(key) {
  const [year, month] = String(key || '').split('-').map(Number);
  const now = new Date();
  return {
    year: Number.isFinite(year) ? year : now.getFullYear(),
    month: Number.isFinite(month) ? month : now.getMonth() + 1
  };
}

function monthBounds(key) {
  const { year, month } = parseMonthKey(key);
  return {
    start: new Date(year, month - 1, 1, 0, 0, 0, 0),
    end: new Date(year, month, 0, 23, 59, 59, 999)
  };
}

function monthLabel(key) {
  const { year, month } = parseMonthKey(key);
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function buildMonthCells(key) {
  const { year, month } = parseMonthKey(key);
  const first = new Date(year, month - 1, 1);
  const offset = (first.getDay() + 6) % 7; // Monday-first calendar.
  const today = localDateKey(new Date());
  return Array.from({ length: 42 }, (_, i) => {
    const date = new Date(year, month - 1, 1 - offset + i);
    const dayKey = localDateKey(date);
    return {
      date,
      key: dayKey,
      day: date.getDate(),
      inMonth: date.getMonth() === month - 1,
      isToday: dayKey === today
    };
  });
}

function dayBadge(v) {
  if (!v) return { day: '—', month: '' };
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return { day: '—', month: '' };
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: d.toLocaleDateString(undefined, { month: 'short' })
  };
}

function statusChip(exam) {
  if (exam.status === 'active') return <span className="exam-ov-chip exam-ov-chip--green"><span className="exo-dot exo-dot--pulse" /> Open now</span>;
  if (exam.status === 'closed') return <span className="exam-ov-chip exam-ov-chip--gray">Closed</span>;
  if (exam.scheduledStart) return <span className="exam-ov-chip exam-ov-chip--amber">Scheduled</span>;
  return <span className="exam-ov-chip exam-ov-chip--amber">Draft</span>;
}

function resultsChip(exam) {
  const at = exam.resultsReleasedAt ? new Date(exam.resultsReleasedAt).getTime() : null;
  if (at === null) return <span className="exam-ov-chip exam-ov-chip--red">Hidden</span>;
  if (at <= Date.now()) return <span className="exam-ov-chip exam-ov-chip--green">Released</span>;
  return <span className="exam-ov-chip exam-ov-chip--amber">Scheduled</span>;
}

function publicationChip(status) {
  if (status === 'released') return <span className="exam-ov-chip exam-ov-chip--green">Released</span>;
  if (status === 'scheduled') return <span className="exam-ov-chip exam-ov-chip--amber">Scheduled</span>;
  if (status === 'awaiting') return <span className="exam-ov-chip exam-ov-chip--blue">Awaiting release</span>;
  if (status === 'hidden') return <span className="exam-ov-chip exam-ov-chip--red">Hidden</span>;
  return <span className="exam-ov-chip exam-ov-chip--gray">Not ready</span>;
}

function percentText(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(1)}%`;
}

// Pass rates below 80% are worth reviewing; below 50% is critical. The same
// thresholds drive table chips, meters and the insight rank cards so the colour
// always means the same thing across the panel.
const PRIORITY_PASS_RATE_CEILING = 80;

function passRateTone(value) {
  if (value === null || value === undefined) return 'gray';
  const n = Number(value);
  if (!Number.isFinite(n)) return 'gray';
  if (n >= 80) return 'green';
  if (n >= 50) return 'amber';
  return 'red';
}

function passRateLevel(value) {
  const tone = passRateTone(value);
  if (tone === 'green') return 'On track';
  if (tone === 'amber') return 'Needs attention';
  if (tone === 'red') return 'Critical';
  return 'No data';
}

function insightMeta(row) {
  const parts = [];
  if (row?.subject) parts.push(row.subject);
  if (row?.gradeLevel !== null && row?.gradeLevel !== undefined && row?.gradeLevel !== '') {
    parts.push(`Grade ${row.gradeLevel}`);
  }
  parts.push(`${Number(row?.submittedCount || 0)} submitted`);
  return parts.join(' · ');
}

function insightGapText(row) {
  const total = Number(row?.submittedCount || 0);
  if (total <= 0) return '';
  const rate = Number(row?.passRate || 0);
  const failed = row?.failedCount != null
    ? Number(row.failedCount)
    : Math.max(0, total - Math.round((total * rate) / 100));
  if (!Number.isFinite(failed) || failed <= 0) return '';
  return `${failed} of ${total} below pass mark`;
}

function issueSeverityLabel(severity) {
  if (severity === 'high') return 'High';
  if (severity === 'medium') return 'Medium';
  return 'Low';
}

function examStatusTone(status) {
  if (status === 'active') return 'green';
  if (status === 'closed') return 'gray';
  return 'amber';
}

// The print sheet reads the same results endpoint every other results view
// uses. Fold either the flat row shape or the older nested session/student
// shape into one predictable row so the sheet can never render `[object Object]`
// or drop a submission.
function normalizePrintRow(r) {
  const sess = r?.session || {};
  const st = r?.student && typeof r.student === 'object' ? r.student : {};
  const studentId = r?.studentId
    || st.studentId
    || (typeof r?.student === 'string' || typeof r?.student === 'number' ? r.student : '')
    || sess.studentId
    || '';
  const name = r?.studentName || r?.name
    || [st.firstName, st.lastName].filter(Boolean).join(' ')
    || studentId;
  const toCount = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    ...r,
    sessionId: r?.sessionId || sess._id || '',
    studentId,
    studentName: name,
    grade: r?.grade ?? st.grade ?? null,
    section: r?.section ?? st.section ?? '',
    status: r?.status || sess.status || 'submitted',
    score: r?.score ?? sess.score ?? null,
    correctCount: toCount(r?.correctCount),
    questionCount: toCount(r?.questionCount)
  };
}

function computePrintStats(rows, passMark, passMarkRaw, maxMarks) {
  const scores = rows
    .map(r => (r.score == null ? null : Number(r.score)))
    .filter(v => v != null && Number.isFinite(v));
  const total = rows.length;
  const passed = passMark != null ? scores.filter(s => s >= passMark).length : null;
  const failed = passMark != null ? scores.length - passed : null;
  const passRate = passMark != null && scores.length ? (passed / scores.length) * 100 : null;
  const failRate = passRate != null ? 100 - passRate : null;
  const average = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const rawPass = passMarkRaw != null
    ? passMarkRaw
    : (passMark != null && maxMarks != null ? (passMark * maxMarks) / 100 : null);
  return {
    total,
    scored: scores.length,
    passed,
    failed,
    passRate,
    failRate,
    average,
    highest: scores.length ? Math.max(...scores) : null,
    lowest: scores.length ? Math.min(...scores) : null,
    passMark,
    passMarkRaw: rawPass,
    maxMarks
  };
}

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'dashboard' },
  { id: 'exams', label: 'All Exams', icon: 'fileText' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'results', label: 'Results & Publication', icon: 'grad' },
  { id: 'proctor', label: 'Proctoring', icon: 'shield' },
  { id: 'print', label: 'Print Results', icon: 'printer' },
  { id: 'insights', label: 'Assessment Insights', icon: 'chart' }
];

const EXAM_FILTER_DEFAULTS = {
  q: '', grade: '', subjectId: '', status: '', academicYear: '', semester: '', createdBy: '',
  sortBy: 'createdAt', sortOrder: 'desc'
};
const RESULT_FILTER_DEFAULTS = { q: '', grade: '', academicYear: '', publication: '' };
const CALENDAR_FILTER_DEFAULTS = { q: '', grade: '' };
const INSIGHT_FILTER_DEFAULTS = { q: '', grade: '', sort: 'risk' };

const EXAM_SORT_OPTIONS = [
  { value: 'createdAt:desc', label: 'Newest first' },
  { value: 'createdAt:asc', label: 'Oldest first' },
  { value: 'title:asc', label: 'Title A–Z' },
  { value: 'gradeLevel:asc', label: 'Lowest grade' },
  { value: 'scheduledStart:desc', label: 'Latest scheduled start' }
];

const PUBLICATION_FILTER_OPTIONS = [
  { value: '', label: 'All publication states' },
  { value: 'released', label: 'Released' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'awaiting', label: 'Awaiting publication' },
  { value: 'hidden', label: 'Hidden' },
  { value: 'not-ready', label: 'Not ready' }
];

export default function ExamOversight() {
  const { session } = useAuth();
  const { base, isDirector, isAcademic } = useRoleFlags();
  const [activeTab, setActiveTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [options, setOptions] = useState({ subjects: [], creators: [], academicYears: [] });
  const [exams, setExams] = useState({ exams: [], total: 0, page: 1, limit: 50 });
  const [results, setResults] = useState([]);
  const [calendar, setCalendar] = useState({ events: [], conflicts: [] });
  const [upcomingData, setUpcomingData] = useState([]);
  const [insights, setInsights] = useState({ examSummaries: [], lowestPassRate: [], highestPassRate: [] });
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [examsLoading, setExamsLoading] = useState(true);
  const [resultsLoading, setResultsLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [insightsLoading, setInsightsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [examFilters, setExamFilters] = useState({ ...EXAM_FILTER_DEFAULTS });
  const [examPage, setExamPage] = useState(1);
  const [resultFilters, setResultFilters] = useState({ ...RESULT_FILTER_DEFAULTS });
  const [calendarFilters, setCalendarFilters] = useState({ ...CALENDAR_FILTER_DEFAULTS });
  const [calendarMonth, setCalendarMonth] = useState(() => monthKey(new Date()));
  const [insightFilters, setInsightFilters] = useState({ ...INSIGHT_FILTER_DEFAULTS });
  const [selectedExamId, setSelectedExamId] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [releasingId, setReleasingId] = useState('');
  const [releaseDialog, setReleaseDialog] = useState(null);

  // Proctoring state
  const [proctorExamId, setProctorExamId] = useState('');
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const tabsNavRef = useRef(null);

  // Print state
  const [printExam, setPrintExam] = useState('');
  const [printSelectedSections, setPrintSelectedSections] = useState([]);
  const [printExams, setPrintExams] = useState([]);
  const [printExamsLoading, setPrintExamsLoading] = useState(false);
  const [printExamResults, setPrintExamResults] = useState([]);
  const [printPassMark, setPrintPassMark] = useState(null);
  const [printPassMarkRaw, setPrintPassMarkRaw] = useState(null);
  const [printMaxMarks, setPrintMaxMarks] = useState(null);
  const [printLoading, setPrintLoading] = useState(false);
  const [printError, setPrintError] = useState('');

  const currentAcademicYear = options.academicYears?.find(y => y.isCurrent)?.name
    || session?.academicYear
    || '';
  const academicYearCur = currentAcademicYear || '—';

  const showToast = useCallback((msg, kind = 'ok') => {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 5000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const res = await api.get('/exam-oversight/overview');
      setOverview(res.data || null);
    } catch {}
    finally { setOverviewLoading(false); }
  }, []);

  const loadOptions = useCallback(async () => {
    try {
      const res = await api.get('/exam-oversight/options');
      setOptions(res.data || { subjects: [], creators: [], academicYears: [] });
    } catch {}
  }, []);

  const loadExams = useCallback(async () => {
    setExamsLoading(true);
    try {
      const params = { page: examPage, limit: 50, sortBy: examFilters.sortBy, sortOrder: examFilters.sortOrder };
      if (examFilters.q) params.q = examFilters.q;
      if (examFilters.grade) params.grade = examFilters.grade;
      if (examFilters.subjectId) params.subjectId = examFilters.subjectId;
      if (examFilters.status) params.status = examFilters.status;
      if (examFilters.academicYear) params.academicYear = examFilters.academicYear;
      if (examFilters.semester) params.semester = examFilters.semester;
      if (examFilters.createdBy) params.createdBy = examFilters.createdBy;
      const res = await api.get('/exam-oversight/exams', { params });
      setExams(res.data || { exams: [], total: 0, page: 1, limit: 50 });
    } catch {}
    finally { setExamsLoading(false); }
  }, [examFilters, examPage]);

  const loadResults = useCallback(async () => {
    setResultsLoading(true);
    try {
      const params = {};
      if (resultFilters.grade) params.grade = resultFilters.grade;
      if (resultFilters.academicYear) params.academicYear = resultFilters.academicYear;
      if (resultFilters.q) params.q = resultFilters.q;
      const res = await api.get('/exam-oversight/results', { params });
      setResults(res.data?.results || []);
    } catch {}
    finally { setResultsLoading(false); }
  }, [resultFilters.q, resultFilters.grade, resultFilters.academicYear]);

  const loadCalendar = useCallback(async () => {
    setCalendarLoading(true);
    try {
      const { start, end } = monthBounds(calendarMonth);
      const params = { from: start.toISOString(), to: end.toISOString() };
      if (calendarFilters.grade) params.grade = calendarFilters.grade;
      const res = await api.get('/exam-oversight/calendar', { params });
      setCalendar(res.data || { events: [], conflicts: [] });
    } catch {}
    finally { setCalendarLoading(false); }
  }, [calendarFilters.grade, calendarMonth]);

  const loadInsights = useCallback(async () => {
    setInsightsLoading(true);
    try {
      const params = {};
      if (insightFilters.grade) params.grade = insightFilters.grade;
      const res = await api.get('/exam-oversight/insights', { params });
      setInsights(res.data || { examSummaries: [], lowestPassRate: [], highestPassRate: [] });
    } catch {}
    finally { setInsightsLoading(false); }
  }, [insightFilters.grade]);

  const loadUpcoming = useCallback(async () => {
    try {
      const res = await api.get('/exam-oversight/calendar');
      setUpcomingData(res.data?.events || []);
    } catch {}
  }, []);

  useEffect(() => { loadOptions(); loadOverview(); }, [loadOptions, loadOverview]);
  useEffect(() => { loadExams(); }, [loadExams]);
  useEffect(() => { loadResults(); }, [loadResults]);
  useEffect(() => { loadCalendar(); }, [loadCalendar]);
  useEffect(() => { loadInsights(); }, [loadInsights]);
  useEffect(() => { loadUpcoming(); }, [loadUpcoming]);

  // On narrow screens the tab strip scrolls horizontally; keep the active tab
  // in view when a KPI or quick link switches tabs programmatically.
  useEffect(() => {
    const nav = tabsNavRef.current;
    const active = nav?.querySelector('.exam-ov-tab.is-active');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const navRect = nav.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const target = nav.scrollLeft + (activeRect.left - navRect.left) - (nav.clientWidth - activeRect.width) / 2;
    nav.scrollLeft = Math.max(0, Math.min(target, nav.scrollWidth - nav.clientWidth));
  }, [activeTab]);

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadOverview(), loadOptions(), loadExams(), loadResults(),
        loadCalendar(), loadInsights(), loadUpcoming()
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const params = {};
      if (examFilters.q) params.q = examFilters.q;
      if (examFilters.grade) params.grade = examFilters.grade;
      if (examFilters.subjectId) params.subjectId = examFilters.subjectId;
      if (examFilters.status) params.status = examFilters.status;
      if (examFilters.academicYear) params.academicYear = examFilters.academicYear;
      if (examFilters.semester) params.semester = examFilters.semester;
      if (examFilters.createdBy) params.createdBy = examFilters.createdBy;
      const res = await api.get('/exam-oversight/export', { params, responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'exam-oversight.csv';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      showToast(e.response?.data?.error || 'Failed to export exams.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const canReleaseExam = useCallback((exam) => {
    if (!exam) return false;
    if (isDirector) return true;
    return !!exam.createdBy && String(exam.createdBy) === String(session?.admin_id);
  }, [isDirector, session?.admin_id]);

  const releaseExamResults = useCallback(async (exam, releaseDate, message) => {
    if (!exam?._id) return false;
    setReleasingId(exam._id);
    try {
      await api.put(`/admin/exams/${exam._id}/results-release`, { releaseDate });
      showToast(message || (releaseDate
        ? `Results publication updated for ${exam.title}.`
        : `Results hidden for ${exam.title}.`));
      await Promise.all([loadResults(), loadExams(), loadOverview(), loadInsights(), loadCalendar()]);
      return true;
    } catch (e) {
      showToast(e.response?.data?.error || 'Failed to update results publication.', 'error');
      return false;
    } finally {
      setReleasingId('');
    }
  }, [loadResults, loadExams, loadOverview, loadInsights, loadCalendar, showToast]);

  const openReleaseDialog = (exam) => {
    setReleaseDialog({
      exam,
      value: toDateTimeLocal(exam?.resultsReleasedAt),
      saving: false
    });
  };

  const submitReleaseDialog = async () => {
    if (!releaseDialog?.exam) return;
    let releaseDate = null;
    if (releaseDialog.value) {
      const parsed = new Date(releaseDialog.value);
      if (Number.isNaN(parsed.getTime())) {
        showToast('Enter a valid release date and time.', 'error');
        return;
      }
      releaseDate = parsed.toISOString();
    }
    setReleaseDialog(prev => (prev ? { ...prev, saving: true } : prev));
    const ok = await releaseExamResults(
      releaseDialog.exam,
      releaseDate,
      releaseDate
        ? `Publication scheduled for ${releaseDialog.exam.title}.`
        : `Results hidden for ${releaseDialog.exam.title}.`
    );
    if (ok) setReleaseDialog(null);
    else setReleaseDialog(prev => (prev ? { ...prev, saving: false } : prev));
  };

  // Print functions
  // Only papers from the current academic year are offered for printing. The
  // grade comes from the selected exam, so the user only picks the exam and
  // the section; grade and subject are shown in the exam label for clarity.
  useEffect(() => {
    if (activeTab !== 'print') return undefined;
    let cancelled = false;
    setPrintExamsLoading(true);
    setPrintError('');
    const params = { limit: 100 };
    if (currentAcademicYear) params.academicYear = currentAcademicYear;
    api.get('/exam-oversight/exams', { params })
      .then(res => {
        if (cancelled) return;
        const list = res.data?.exams || [];
        setPrintExams(currentAcademicYear
          ? list.filter(ex => String(ex.academicYear || '') === String(currentAcademicYear))
          : list);
      })
      .catch(e => {
        if (!cancelled) setPrintError(e.response?.data?.error || 'Could not load exams for printing.');
      })
      .finally(() => {
        if (!cancelled) setPrintExamsLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeTab, currentAcademicYear]);

  useEffect(() => {
    if (activeTab !== 'print' || !printExam) {
      setPrintExamResults([]);
      setPrintPassMark(null);
      setPrintPassMarkRaw(null);
      setPrintMaxMarks(null);
      setPrintLoading(false);
      return undefined;
    }
    let cancelled = false;
    setPrintLoading(true);
    setPrintError('');
    setPrintExamResults([]);
    setPrintPassMark(null);
    setPrintPassMarkRaw(null);
    setPrintMaxMarks(null);
    api.get(`/admin/exams/${printExam}/results`)
      .then(res => {
        if (cancelled) return;
        setPrintExamResults((res.data?.results || []).map(normalizePrintRow));
        const pm = res.data?.passMark ?? res.data?.exam?.passMark ?? null;
        const pmNum = pm == null ? null : Number(pm);
        setPrintPassMark(Number.isFinite(pmNum) ? pmNum : null);
        const raw = res.data?.passMarkRaw;
        const rawNum = raw == null ? null : Number(raw);
        setPrintPassMarkRaw(Number.isFinite(rawNum) ? rawNum : null);
        const mm = res.data?.maxMarks ?? res.data?.exam?.maxMarks ?? null;
        const mmNum = mm == null ? null : Number(mm);
        setPrintMaxMarks(Number.isFinite(mmNum) && mmNum > 0 ? mmNum : null);
      })
      .catch(e => {
        if (!cancelled) {
          setPrintError(e.response?.data?.error
            || (e.response?.status === 403
              ? 'You do not have permission to view results for this exam.'
              : 'Could not load results for this exam.'));
        }
      })
      .finally(() => {
        if (!cancelled) setPrintLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeTab, printExam]);

  const printSelectedExam = useMemo(
    () => printExams.find(ex => String(ex._id) === String(printExam)) || null,
    [printExams, printExam]
  );
  const printGrade = printSelectedExam?.gradeLevel ?? null;
  const printSubjectName = printSelectedExam?.subject?.name
    || (options.subjects || []).find(s => String(s._id) === String(printSelectedExam?.subjectId))?.name
    || '';
  const printSections = useMemo(() => {
    const targetGrade = printGrade != null ? Number(printGrade) : null;
    const sections = new Set();
    for (const r of printExamResults) {
      const rowGrade = r.grade != null ? Number(r.grade) : null;
      if (targetGrade != null && rowGrade != null && rowGrade !== targetGrade) continue;
      if (r.section) sections.add(String(r.section));
    }
    return [...sections].sort((a, b) => a.localeCompare(b));
  }, [printExamResults, printGrade]);
  // The school pass rule is a percentage (for example 80%). On a paper out of
  // 10 that is 8 marks; on a paper out of 50 it is 40 marks. Keep the percentage
  // comparison for pass/fail and show the raw threshold alongside it.
  const printMax = printMaxMarks
    ?? (Number(printSelectedExam?.maxMarks) > 0 ? Number(printSelectedExam.maxMarks) : null);
  const fmtMark = (v) => {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Math.round(Number(v) * 100) / 100;
    return Number.isInteger(n) ? String(n) : String(n);
  };
  const printSelectedValid = useMemo(
    () => printSections.filter(section => printSelectedSections.includes(section)),
    [printSections, printSelectedSections]
  );
  // Every selected section gets its own block and its own statistics so
  // multiple sections can print in one job without their rows mixing.
  const printSectionReports = useMemo(() => {
    if (!printExam || printSelectedValid.length === 0) return [];
    const targetGrade = printGrade != null ? Number(printGrade) : null;
    return printSelectedValid.map(section => {
      const rows = printExamResults.filter(r => {
        const rowGrade = r.grade != null ? Number(r.grade) : targetGrade;
        const gradeMatches = targetGrade == null || rowGrade == null || rowGrade === targetGrade;
        return gradeMatches && String(r.section || '') === String(section);
      });
      return {
        section,
        rows,
        stats: computePrintStats(rows, printPassMark, printPassMarkRaw, printMax)
      };
    });
  }, [printExam, printSelectedValid, printGrade, printExamResults, printPassMark, printPassMarkRaw, printMax]);
  const togglePrintSection = (section) => {
    setPrintSelectedSections(prev => (
      prev.includes(section) ? prev.filter(s => s !== section) : [...prev, section]
    ));
  };
  const allPrintSectionsSelected = printSections.length > 0
    && printSections.every(section => printSelectedSections.includes(section));
  const fmtRate = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v).toFixed(1)}%`);
  const printExamLabel = (ex) => {
    const subject = ex.subject?.name
      || (options.subjects || []).find(s => String(s._id) === String(ex.subjectId))?.name
      || 'No subject';
    return `${subject} — ${ex.title} (Grade ${ex.gradeLevel})`;
  };

  const doPrint = () => { window.print(); };

  const stats = overview?.stats || { totalExams: 0, activeNow: 0, upcoming: 0, awaitingResults: 0, resultsReleased: 0 };
  const pagesTotal = Math.max(1, Math.ceil((exams.total || 0) / (exams.limit || 50)));
  const gradeOptions = [...new Set([
    ...(options.subjects || []).map(s => s.gradeLevel).filter(v => v !== null && v !== undefined),
    9, 10, 11, 12
  ])].sort((a, b) => Number(a) - Number(b));

  const setExamFilter = (key, value) => {
    setExamFilters(f => ({ ...f, [key]: value }));
    setExamPage(1);
  };
  const clearExamFilters = () => {
    setExamFilters({ ...EXAM_FILTER_DEFAULTS });
    setExamPage(1);
  };
  const setResultFilter = (key, value) => setResultFilters(f => ({ ...f, [key]: value }));
  const clearResultFilters = () => setResultFilters({ ...RESULT_FILTER_DEFAULTS });
  const setCalendarFilter = (key, value) => setCalendarFilters(f => ({ ...f, [key]: value }));
  const clearCalendarFilters = () => setCalendarFilters({ ...CALENDAR_FILTER_DEFAULTS });
  const setInsightFilter = (key, value) => setInsightFilters(f => ({ ...f, [key]: value }));
  const clearInsightFilters = () => setInsightFilters({ ...INSIGHT_FILTER_DEFAULTS });

  const activeExamFilterCount = ['q', 'grade', 'subjectId', 'status', 'academicYear', 'semester', 'createdBy']
    .filter((key) => examFilters[key]).length;
  const activeResultFilterCount = ['q', 'grade', 'academicYear', 'publication']
    .filter((key) => resultFilters[key]).length;
  const activeCalendarFilterCount = ['q', 'grade'].filter((key) => calendarFilters[key]).length;
  const activeInsightFilterCount = ['q', 'grade'].filter((key) => insightFilters[key]).length;

  const recentExams = useMemo(() => (exams.exams || []).slice(0, 5), [exams.exams]);
  const overviewIssues = overview?.issues || [];
  const upcomingEvents = useMemo(() => {
    const now = Date.now();
    return (upcomingData || [])
      .filter((ev) => ev.exam?.scheduledStart && new Date(ev.exam.scheduledStart).getTime() >= now)
      .sort((a, b) => new Date(a.exam.scheduledStart) - new Date(b.exam.scheduledStart))
      .slice(0, 4);
  }, [upcomingData]);

  const calendarEvents = useMemo(() => {
    const q = calendarFilters.q.trim().toLowerCase();
    const events = [...(calendar.events || [])];
    events.sort((a, b) => {
      const ta = new Date(a.exam?.scheduledStart || a.exam?.createdAt || 0).getTime();
      const tb = new Date(b.exam?.scheduledStart || b.exam?.createdAt || 0).getTime();
      return ta - tb;
    });
    if (!q) return events;
    return events.filter((ev) => {
      const ex = ev.exam || {};
      const text = [ex.title, ev.subject?.name, ex.gradeLevel != null ? `grade ${ex.gradeLevel}` : '']
        .filter(Boolean).join(' ').toLowerCase();
      return text.includes(q);
    });
  }, [calendar.events, calendarFilters.q]);

  const calendarCells = useMemo(() => buildMonthCells(calendarMonth), [calendarMonth]);
  const eventsByDay = useMemo(() => {
    const map = {};
    for (const ev of calendar.events || []) {
      const start = ev.exam?.scheduledStart;
      if (!start) continue;
      const d = new Date(start);
      if (Number.isNaN(d.getTime())) continue;
      const key = localDateKey(d);
      if (!map[key]) map[key] = [];
      map[key].push(ev);
    }
    return map;
  }, [calendar.events]);

  const publicationCounts = useMemo(() => {
    const counts = { total: results.length, released: 0, scheduled: 0, awaiting: 0, hidden: 0, 'not-ready': 0 };
    for (const item of results) {
      const rawKey = item.publicationStatus;
      const key = rawKey && rawKey in counts ? rawKey : 'not-ready';
      if (key in counts) counts[key] += 1;
    }
    return counts;
  }, [results]);

  const visibleResults = useMemo(() => {
    if (!resultFilters.publication) return results;
    return results.filter((item) => item.publicationStatus === resultFilters.publication);
  }, [results, resultFilters.publication]);

  const insightRows = useMemo(() => {
    const q = insightFilters.q.trim().toLowerCase();
    const rows = (insights.examSummaries || []).filter((row) => (
      !q || String(row.title || '').toLowerCase().includes(q)
    ));
    const passOf = (row) => (row.passRate == null ? Number.POSITIVE_INFINITY : Number(row.passRate));
    const sorted = [...rows];
    if (insightFilters.sort === 'top') {
      sorted.sort((a, b) => {
        if (a.passRate == null && b.passRate == null) return 0;
        if (a.passRate == null) return 1;
        if (b.passRate == null) return -1;
        return Number(b.passRate) - Number(a.passRate);
      });
    } else if (insightFilters.sort === 'submitted') {
      sorted.sort((a, b) => Number(b.submittedCount || 0) - Number(a.submittedCount || 0));
    } else if (insightFilters.sort === 'average') {
      sorted.sort((a, b) => Number(b.averageScore ?? -1) - Number(a.averageScore ?? -1));
    } else if (insightFilters.sort === 'title') {
      sorted.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    } else {
      sorted.sort((a, b) => passOf(a) - passOf(b));
    }
    return sorted;
  }, [insights.examSummaries, insightFilters.q, insightFilters.sort]);

  const insightSummary = useMemo(() => {
    const withSubs = insightRows.filter((row) => Number(row.submittedCount) > 0);
    const totalSubmitted = insightRows.reduce((sum, row) => sum + Number(row.submittedCount || 0), 0);
    const weightedPassRate = withSubs.length
      ? withSubs.reduce((sum, row) => sum + (Number(row.passRate || 0) * Number(row.submittedCount || 0)), 0)
        / Math.max(1, withSubs.reduce((sum, row) => sum + Number(row.submittedCount || 0), 0))
      : null;
    const scored = insightRows.filter((row) => row.averageScore != null);
    const averageScore = scored.length
      ? scored.reduce((sum, row) => sum + Number(row.averageScore), 0) / scored.length
      : null;
    return { totalSubmitted, weightedPassRate, averageScore, withSubs };
  }, [insightRows]);

  const highestInsight = useMemo(() => [...insightSummary.withSubs]
    .filter((row) => row.passRate != null)
    .sort((a, b) => Number(b.passRate) - Number(a.passRate)
      || Number(b.submittedCount || 0) - Number(a.submittedCount || 0))
    .slice(0, 5), [insightSummary.withSubs]);
  const priorityInsight = useMemo(() => [...insightSummary.withSubs]
    .filter((row) => row.passRate != null && Number(row.passRate) < PRIORITY_PASS_RATE_CEILING)
    .sort((a, b) => Number(a.passRate) - Number(b.passRate)
      || Number(b.submittedCount || 0) - Number(a.submittedCount || 0))
    .slice(0, 5), [insightSummary.withSubs]);

  const shiftCalendarMonth = (delta) => {
    setCalendarMonth((prev) => {
      const { year, month } = parseMonthKey(prev);
      return monthKey(new Date(year, month - 1 + delta, 1));
    });
  };

  const examMenuItems = (exam) => {
    const items = [
      { label: 'View details', icon: 'eye', onClick: () => setSelectedExamId(exam._id), key: 'details' },
      { label: 'Open questions', icon: 'fileText', to: `${base}/exam-questions/${exam._id}`, key: 'questions' },
      { label: 'View results', icon: 'poll', to: `${base}/exam-results/${exam._id}`, key: 'results' }
    ];
    if (exam.status === 'active') {
      items.push({ label: 'Live monitor', icon: 'monitor', to: `${base}/exam-live/${exam._id}`, key: 'live' });
    }
    if (canReleaseExam(exam)) {
      items.push({ divider: true, key: 'publication-sep' });
      const releaseAt = exam.resultsReleasedAt ? new Date(exam.resultsReleasedAt).getTime() : null;
      if (releaseAt === null || releaseAt > Date.now()) {
        items.push({
          label: 'Release results now',
          icon: 'check',
          key: 'release-now',
          disabled: releasingId === exam._id,
          onClick: () => releaseExamResults(exam, new Date().toISOString(), `Results released for ${exam.title}.`)
        });
      }
      items.push({
        label: 'Schedule release…',
        icon: 'calendar',
        key: 'schedule-release',
        onClick: () => openReleaseDialog(exam)
      });
      if (releaseAt !== null) {
        items.push({
          label: 'Hide results',
          icon: 'x',
          key: 'hide-results',
          disabled: releasingId === exam._id,
          onClick: () => releaseExamResults(exam, null, `Results hidden for ${exam.title}.`)
        });
      }
    }
    return items;
  };

  const resultMenuItems = (item) => {
    const ex = item.exam || {};
    const items = [
      { label: 'View results', icon: 'poll', to: `${base}/exam-results/${ex._id}`, key: 'results' },
      { label: 'View details', icon: 'eye', onClick: () => setSelectedExamId(ex._id), key: 'details' },
      { label: 'Open questions', icon: 'fileText', to: `${base}/exam-questions/${ex._id}`, key: 'questions' }
    ];
    if (canReleaseExam(ex)) {
      items.push({ divider: true, key: 'publication-sep' });
      if (item.publicationStatus !== 'released') {
        items.push({
          label: 'Release results now',
          icon: 'check',
          key: 'release-now',
          disabled: releasingId === ex._id,
          onClick: () => releaseExamResults(ex, new Date().toISOString(), `Results released for ${ex.title || 'the exam'}.`)
        });
      }
      items.push({
        label: 'Schedule release…',
        icon: 'calendar',
        key: 'schedule-release',
        onClick: () => openReleaseDialog(ex)
      });
      if (ex.resultsReleasedAt) {
        items.push({
          label: 'Hide results',
          icon: 'x',
          key: 'hide-results',
          disabled: releasingId === ex._id,
          onClick: () => releaseExamResults(ex, null, `Results hidden for ${ex.title || 'the exam'}.`)
        });
      }
    }
    return items;
  };

  const insightMenuItems = (row) => [
    { label: 'View details', icon: 'eye', onClick: () => setSelectedExamId(row.examId), key: 'details' },
    { label: 'Open questions', icon: 'fileText', to: `${base}/exam-questions/${row.examId}`, key: 'questions' },
    { label: 'View results', icon: 'poll', to: `${base}/exam-results/${row.examId}`, key: 'results' }
  ];

  const openExamsWithStatus = (status) => {
    setExamFilters({ ...EXAM_FILTER_DEFAULTS, status });
    setExamPage(1);
    setActiveTab('exams');
  };
  const openResultsWithPublication = (publication) => {
    setResultFilters({ ...RESULT_FILTER_DEFAULTS, publication });
    setActiveTab('results');
  };

  const kpis = [
    {
      key: 'total',
      label: 'Total Exams',
      value: stats.totalExams,
      detail: 'Across all grades & subjects',
      icon: 'presentation',
      tone: 'blue',
      onClick: () => setActiveTab('exams')
    },
    {
      key: 'active',
      label: 'Active Now',
      value: stats.activeNow,
      detail: 'Currently open for students',
      icon: 'zap',
      tone: 'green',
      onClick: () => openExamsWithStatus('active')
    },
    {
      key: 'upcoming',
      label: 'Upcoming',
      value: stats.upcoming,
      detail: 'Scheduled to start',
      icon: 'calendar',
      tone: 'indigo',
      onClick: () => setActiveTab('calendar')
    },
    {
      key: 'awaiting',
      label: 'Awaiting Results',
      value: stats.awaitingResults,
      detail: 'Closed, not yet published',
      icon: 'clock',
      tone: 'amber',
      onClick: () => openResultsWithPublication('awaiting')
    },
    {
      key: 'released',
      label: 'Results Released',
      value: stats.resultsReleased,
      detail: 'Visible to students & parents',
      icon: 'checkCircle',
      tone: 'teal',
      onClick: () => openResultsWithPublication('released')
    }
  ];

  const tabBadge = (tabId) => {
    if (tabId === 'exams') return exams.total || stats.totalExams || 0;
    if (tabId === 'calendar') return (calendar.conflicts || []).length;
    if (tabId === 'results') return publicationCounts.awaiting || 0;
    if (tabId === 'insights') return (insights.examSummaries || []).length;
    return 0;
  };

  const publicationStatCards = [
    { key: '', label: 'All results', count: publicationCounts.total, tone: 'blue' },
    { key: 'released', label: 'Released', count: publicationCounts.released, tone: 'green' },
    { key: 'scheduled', label: 'Scheduled', count: publicationCounts.scheduled, tone: 'amber' },
    { key: 'awaiting', label: 'Awaiting', count: publicationCounts.awaiting, tone: 'blue' },
    { key: 'hidden', label: 'Hidden', count: publicationCounts.hidden + publicationCounts['not-ready'], tone: 'red' }
  ];

  return (
    <div className="exam-ov-page">
      {toast && (
        <div className={`exo-toast exo-toast--${toast.kind || 'ok'}`} role="status">
          <Icon name={toast.kind === 'error' ? 'alertCircle' : 'checkCircle'} size={16} />
          <span>{toast.msg}</span>
          <button type="button" className="exo-toast__close" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      <header className="exam-ov-hero">
        <div className="exam-ov-hero__content">
          <span className="exam-ov-kicker"><Icon name="presentation" size={13} /> Exam command center</span>
          <h1 className="exam-ov-hero__title">Exams &amp; Assessment</h1>
          <p className="exam-ov-hero__subtitle">
            One clear workspace for every paper, schedule, live sitting, publication decision and result analysis across the school.
          </p>
          <div className="exam-ov-hero__meta">
            <div className="exam-ov-meta-pill">
              <Icon name="calendar" size={13} />
              <span className="exam-ov-meta-pill__label">Academic Year</span>
              <span className="exam-ov-meta-pill__value">{academicYearCur}</span>
            </div>
            <div className="exam-ov-meta-pill">
              <Icon name="grad" size={13} />
              <span className="exam-ov-meta-pill__label">Oversight</span>
              <span className="exam-ov-meta-pill__value">{isDirector ? 'Director' : isAcademic ? 'Academic coordinator' : 'Staff'}</span>
            </div>
            <div className="exam-ov-meta-pill">
              <Icon name="fileText" size={13} />
              <span className="exam-ov-meta-pill__label">Papers</span>
              <span className="exam-ov-meta-pill__value">{stats.totalExams}</span>
            </div>
            {stats.activeNow > 0 && (
              <div className="exam-ov-meta-pill exam-ov-meta-pill--live">
                <span className="exo-dot exo-dot--pulse" />
                <span className="exam-ov-meta-pill__value">{stats.activeNow} live now</span>
              </div>
            )}
          </div>
        </div>
        <div className="exam-ov-actions">
          <button type="button" className="exam-ov-btn" onClick={handleExport} disabled={exporting}>
            <Icon name="download" size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button type="button" className="exam-ov-btn exam-ov-btn--primary" onClick={refreshAll} disabled={refreshing}>
            <Icon name="refresh" size={14} /> {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <nav ref={tabsNavRef} className="exam-ov-tabs" aria-label="Exam workspace sections">
        {TABS.map((tab) => {
          const badge = tabBadge(tab.id);
          const badgeTone = tab.id === 'calendar' ? 'danger' : 'neutral';
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={activeTab === tab.id}
              className={`exam-ov-tab ${activeTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <Icon name={tab.icon} size={14} />
              <span>{tab.label}</span>
              {badge > 0 && (
                <span className={`exam-ov-tab__badge${badgeTone === 'danger' ? ' is-danger' : ''}`}>{badge}</span>
              )}
            </button>
          );
        })}
      </nav>

      {activeTab === 'overview' && (
        <div className="exo-stack">
          <section className="exo-kpi-grid" aria-label="Exam summary">
            {kpis.map((kpi) => (
              <button
                key={kpi.key}
                type="button"
                className={`exo-kpi exo-kpi--${kpi.tone}`}
                onClick={kpi.onClick}
              >
                <span className="exo-kpi__top">
                  <span className="exo-kpi__label">{kpi.label}</span>
                  <span className="exo-kpi__icon"><Icon name={kpi.icon} size={18} /></span>
                </span>
                <span className="exo-kpi__value">{kpi.value}</span>
                <span className="exo-kpi__detail">{kpi.detail}</span>
              </button>
            ))}
          </section>

          <div className="exo-overview-grid">
            <article className="exo-card">
              <header className="exo-card__head">
                <div>
                  <h2 className="exo-card__title">Recent Exams</h2>
                  <p className="exo-card__sub">Latest papers across the school</p>
                </div>
                <button type="button" className="exo-text-btn" onClick={() => setActiveTab('exams')}>
                  View all <Icon name="chevronRight" size={13} />
                </button>
              </header>
              <div className="exo-list">
                {examsLoading && recentExams.length === 0 ? (
                  <div className="exo-loading"><span className="spinner spinner-sm" /> Loading exams…</div>
                ) : recentExams.length === 0 ? (
                  <div className="exo-empty-inline">No exams have been created yet.</div>
                ) : recentExams.map((ex) => (
                  <div className="exo-list-item" key={ex._id}>
                    <span className="exo-list-icon"><Icon name="presentation" size={16} /></span>
                    <div className="exo-list-copy">
                      <button type="button" className="exo-item-title" onClick={() => setSelectedExamId(ex._id)}>
                        {ex.title}
                      </button>
                      <span className="exo-list-sub">
                        {ex.subject?.name || 'No subject'} · Grade {ex.gradeLevel || '—'}
                        {ex.academicYear ? ` · ${ex.academicYear}` : ''}
                      </span>
                    </div>
                    {statusChip(ex)}
                    <RowMenu title="Exam actions" items={examMenuItems(ex)} />
                  </div>
                ))}
              </div>
            </article>

            <div className="exo-overview-side">
              <article className="exo-card">
                <header className="exo-card__head">
                  <div>
                    <h2 className="exo-card__title">Upcoming Schedule</h2>
                    <p className="exo-card__sub">The next papers on the calendar</p>
                  </div>
                  <button type="button" className="exo-text-btn" onClick={() => setActiveTab('calendar')}>
                    Open schedule <Icon name="chevronRight" size={13} />
                  </button>
                </header>
                <div className="exo-list">
                  {calendarLoading && upcomingEvents.length === 0 ? (
                    <div className="exo-loading"><span className="spinner spinner-sm" /> Loading schedule…</div>
                  ) : upcomingEvents.length === 0 ? (
                    <div className="exo-empty-inline">No upcoming exams are scheduled.</div>
                  ) : upcomingEvents.map((ev) => {
                    const ex = ev.exam || {};
                    const badge = dayBadge(ex.scheduledStart);
                    return (
                      <div className="exo-list-item" key={ex._id}>
                        <span className="exo-date-badge">
                          <strong>{badge.day}</strong>
                          <small>{badge.month}</small>
                        </span>
                        <div className="exo-list-copy">
                          <button type="button" className="exo-item-title" onClick={() => setSelectedExamId(ex._id)}>
                            {ex.title || 'Untitled exam'}
                          </button>
                          <span className="exo-list-sub">
                            {ev.subject?.name || 'No subject'} · Grade {ex.gradeLevel} · {fmtTime(ex.scheduledStart)}
                          </span>
                        </div>
                        {statusChip(ex)}
                      </div>
                    );
                  })}
                </div>
              </article>

              <article className="exo-card">
                <header className="exo-card__head">
                  <div>
                    <h2 className="exo-card__title">Needs Attention</h2>
                    <p className="exo-card__sub">Readiness and scheduling checks</p>
                  </div>
                  <span className={`exam-ov-chip ${overviewIssues.length ? 'exam-ov-chip--red' : 'exam-ov-chip--green'}`}>
                    {overviewIssues.length ? `${overviewIssues.length} issue${overviewIssues.length === 1 ? '' : 's'}` : 'All clear'}
                  </span>
                </header>
                <div className="exo-issue-list">
                  {overviewLoading && overviewIssues.length === 0 ? (
                    <div className="exo-loading"><span className="spinner spinner-sm" /> Checking exams…</div>
                  ) : overviewIssues.length === 0 ? (
                    <div className="exo-clear-state">
                      <span className="exo-clear-state__icon"><Icon name="checkCircle" size={20} /></span>
                      <div>
                        <strong>Everything looks healthy</strong>
                        <span>No scheduling, readiness or configuration issues detected.</span>
                      </div>
                    </div>
                  ) : overviewIssues.slice(0, 6).map((issue, idx) => (
                    <button
                      type="button"
                      className={`exo-issue exo-issue--${issue.severity || 'low'}`}
                      key={`${issue.type || 'issue'}-${issue.examId || idx}-${idx}`}
                      onClick={() => issue.examId && setSelectedExamId(issue.examId)}
                    >
                      <span className={`exo-severity exo-severity--${issue.severity || 'low'}`}>
                        {issueSeverityLabel(issue.severity)}
                      </span>
                      <span className="exo-issue__copy">
                        <strong>{issue.title || 'Exam'}</strong>
                        <span>{issue.message}</span>
                        {issue.gradeLevel != null && <small>Grade {issue.gradeLevel}</small>}
                      </span>
                      <Icon name="chevronRight" size={14} />
                    </button>
                  ))}
                </div>
              </article>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'exams' && (
        <section className="exam-ov-panel">
          <header className="exam-ov-panel__header">
            <div>
              <h2 className="exam-ov-panel__title">All Exams</h2>
              <p className="exam-ov-panel__subtitle">Every paper in the school — inspect details, questions, participation and publication at a glance.</p>
            </div>
            <span className="exam-ov-chip exam-ov-chip--gray">{exams.total || 0} total</span>
          </header>

          <div className="exo-filterbar" role="search" aria-label="Filter exams">
            <label className="exo-field exo-field--search">
              <span>Search</span>
              <div className="exo-input-icon">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  placeholder="Search exam title…"
                  aria-label="Search exams"
                  value={examFilters.q}
                  onChange={(e) => setExamFilter('q', e.target.value)}
                />
              </div>
            </label>
            <label className="exo-field">
              <span>Grade</span>
              <select aria-label="Filter by grade" value={examFilters.grade} onChange={(e) => setExamFilter('grade', e.target.value)}>
                <option value="">All grades</option>
                {gradeOptions.map((g) => <option key={g} value={g}>Grade {g}</option>)}
              </select>
            </label>
            <label className="exo-field">
              <span>Subject</span>
              <select aria-label="Filter by subject" value={examFilters.subjectId} onChange={(e) => setExamFilter('subjectId', e.target.value)}>
                <option value="">All subjects</option>
                {(options.subjects || []).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
              </select>
            </label>
            <label className="exo-field">
              <span>Status</span>
              <select aria-label="Filter by status" value={examFilters.status} onChange={(e) => setExamFilter('status', e.target.value)}>
                <option value="">All statuses</option>
                <option value="pending">Draft / Pending</option>
                <option value="active">Open now</option>
                <option value="closed">Closed</option>
              </select>
            </label>
            <label className="exo-field">
              <span>Creator</span>
              <select aria-label="Filter by creator" value={examFilters.createdBy} onChange={(e) => setExamFilter('createdBy', e.target.value)}>
                <option value="">All creators</option>
                {(options.creators || []).map((c) => (
                  <option key={c._id} value={c._id}>
                    {[c.firstName, c.lastName].filter(Boolean).join(' ') || c.role || c._id}
                  </option>
                ))}
              </select>
            </label>
            <label className="exo-field">
              <span>Year</span>
              <select aria-label="Filter by academic year" value={examFilters.academicYear} onChange={(e) => setExamFilter('academicYear', e.target.value)}>
                <option value="">All years</option>
                {(options.academicYears || []).map((y) => {
                  const value = y.name || y;
                  return <option key={value} value={value}>{value}</option>;
                })}
              </select>
            </label>
            <label className="exo-field">
              <span>Semester</span>
              <select aria-label="Filter by semester" value={examFilters.semester} onChange={(e) => setExamFilter('semester', e.target.value)}>
                <option value="">Both</option>
                <option value="1">Semester 1</option>
                <option value="2">Semester 2</option>
              </select>
            </label>
            <label className="exo-field">
              <span>Sort</span>
              <select
                aria-label="Sort exams"
                value={`${examFilters.sortBy}:${examFilters.sortOrder}`}
                onChange={(e) => {
                  const [sortBy, sortOrder] = e.target.value.split(':');
                  setExamFilters(f => ({ ...f, sortBy, sortOrder }));
                  setExamPage(1);
                }}
              >
                {EXAM_SORT_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="exam-ov-btn exo-filter-clear"
              onClick={clearExamFilters}
              disabled={activeExamFilterCount === 0}
            >
              Clear{activeExamFilterCount > 0 ? ` (${activeExamFilterCount})` : ''}
            </button>
          </div>

          {examsLoading && (exams.exams || []).length === 0 ? (
            <div className="exo-loading exo-loading--panel"><span className="spinner" /></div>
          ) : (exams.exams || []).length === 0 ? (
            <div className="exo-empty">
              <span className="exo-empty__icon"><Icon name="search" size={24} /></span>
              <strong>No exams match these filters</strong>
              <span>Try a different search term or clear the active filters.</span>
              {activeExamFilterCount > 0 && (
                <button type="button" className="exam-ov-btn" onClick={clearExamFilters}>Clear filters</button>
              )}
            </div>
          ) : (
            <div className="exo-table-wrap">
              <table className="exo-table">
                <thead>
                  <tr>
                    <th>Exam</th>
                    <th>Creator</th>
                    <th>Status</th>
                    <th>Readiness</th>
                    <th>Participation</th>
                    <th>Publication</th>
                    <th>Scheduled start</th>
                    <th className="exo-th-actions"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {(exams.exams || []).map((ex) => {
                    const totalSessions = Number(ex.sessionCount || 0);
                    const submitted = Number(ex.submittedCount || 0);
                    const pct = totalSessions > 0 ? Math.min(100, Math.round((submitted / totalSessions) * 100)) : 0;
                    return (
                      <tr key={ex._id}>
                        <td>
                          <button type="button" className="exo-row-title" onClick={() => setSelectedExamId(ex._id)}>
                            {ex.title}
                          </button>
                          <div className="exo-row-sub">
                            {ex.subject?.name || 'No subject'} · Grade {ex.gradeLevel}
                            {ex.academicYear ? ` · ${ex.academicYear}` : ''}
                          </div>
                          <div className="exo-row-links">
                            <Link className="exo-quick-link" to={`${base}/exam-questions/${ex._id}`}>
                              <Icon name="fileText" size={12} /> Questions
                            </Link>
                            <Link className="exo-quick-link" to={`${base}/exam-results/${ex._id}`}>
                              <Icon name="poll" size={12} /> Results
                            </Link>
                          </div>
                        </td>
                        <td className="exo-td-muted">{ex.createdByUser?.name || '—'}</td>
                        <td>{statusChip(ex)}</td>
                        <td>
                          <div className="exo-readiness">
                            <span className="exo-readiness__count">{ex.questionCount ?? 0}</span>
                            <span className="exo-readiness__label">question{Number(ex.questionCount) === 1 ? '' : 's'}</span>
                          </div>
                        </td>
                        <td>
                          <div className="exo-participation">
                            <span><strong>{submitted}</strong> / {totalSessions}</span>
                            <div className="exo-meter" aria-hidden="true">
                              <span style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td>{resultsChip(ex)}</td>
                        <td className="exo-td-muted">{fmtDateTime(ex.scheduledStart)}</td>
                        <td className="exo-td-actions">
                          <RowMenu title="Exam actions" items={examMenuItems(ex)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="exam-ov-pagination">
            <span className="exo-pagination-info">
              Page {exams.page || examPage} of {pagesTotal} · {exams.total || 0} exam(s)
            </span>
            <div className="exam-ov-pagination__group">
              <button type="button" className="exam-ov-btn" disabled={examPage <= 1 || examsLoading} onClick={() => setExamPage((p) => Math.max(1, p - 1))}>
                Previous
              </button>
              <button type="button" className="exam-ov-btn" disabled={examPage >= pagesTotal || examsLoading} onClick={() => setExamPage((p) => p + 1)}>
                Next
              </button>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'calendar' && (
        <section className="exam-ov-panel">
          <header className="exam-ov-panel__header">
            <div>
              <h2 className="exam-ov-panel__title">Exam Calendar</h2>
              <p className="exam-ov-panel__subtitle">Browse scheduled and recent papers month by month, with timetable conflicts surfaced immediately.</p>
            </div>
            {(calendar.conflicts || []).length > 0 ? (
              <span className="exam-ov-chip exam-ov-chip--red">
                <Icon name="alertTriangle" size={13} /> {(calendar.conflicts || []).length} conflict{(calendar.conflicts || []).length === 1 ? '' : 's'}
              </span>
            ) : (
              <span className="exam-ov-chip exam-ov-chip--green"><Icon name="checkCircle" size={13} /> No conflicts</span>
            )}
          </header>

          <div className="exo-filterbar" role="search" aria-label="Filter calendar">
            <label className="exo-field exo-field--search">
              <span>Search</span>
              <div className="exo-input-icon">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  placeholder="Search exam or subject…"
                  aria-label="Search calendar"
                  value={calendarFilters.q}
                  onChange={(e) => setCalendarFilter('q', e.target.value)}
                />
              </div>
            </label>
            <label className="exo-field">
              <span>Grade</span>
              <select aria-label="Filter calendar by grade" value={calendarFilters.grade} onChange={(e) => setCalendarFilter('grade', e.target.value)}>
                <option value="">All grades</option>
                {gradeOptions.map((g) => <option key={g} value={g}>Grade {g}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="exam-ov-btn exo-filter-clear"
              onClick={clearCalendarFilters}
              disabled={activeCalendarFilterCount === 0}
            >
              Clear{activeCalendarFilterCount > 0 ? ` (${activeCalendarFilterCount})` : ''}
            </button>
          </div>

          {(calendar.conflicts || []).length > 0 && (
            <div className="exo-conflict-note">
              <Icon name="alertTriangle" size={16} />
              <div>
                <strong>Timetable conflicts detected</strong>
                <span>
                  {(calendar.conflicts || []).slice(0, 2).map((c) => c.message).filter(Boolean).join(' · ')
                    || 'Some papers overlap for the same grade.'}
                </span>
              </div>
            </div>
          )}

          <div className="exo-calendar-layout">
            <div className="exo-card exo-cal-card">
              <div className="exo-cal-nav">
                <div className="exo-cal-nav__title">
                  <strong>{monthLabel(calendarMonth)}</strong>
                  <span>{(calendar.events || []).length} paper{(calendar.events || []).length === 1 ? '' : 's'} returned for this view</span>
                </div>
                <div className="exo-cal-nav__controls">
                  <button type="button" className="exo-icon-btn" aria-label="Previous month" onClick={() => shiftCalendarMonth(-1)}>
                    <Icon name="chevronLeft" size={16} />
                  </button>
                  <button type="button" className="exam-ov-btn" onClick={() => setCalendarMonth(monthKey(new Date()))}>Today</button>
                  <button type="button" className="exo-icon-btn" aria-label="Next month" onClick={() => shiftCalendarMonth(1)}>
                    <Icon name="chevronRight" size={16} />
                  </button>
                </div>
              </div>
              <div className="exo-cal-weekdays" aria-hidden="true">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => <span key={day}>{day}</span>)}
              </div>
              <div className="exo-cal-grid" role="grid" aria-label={`${monthLabel(calendarMonth)} exam calendar`}>
                {calendarCells.map((cell) => {
                  const dayEvents = (eventsByDay[cell.key] || []).filter((ev) => {
                    const q = calendarFilters.q.trim().toLowerCase();
                    if (!q) return true;
                    const ex = ev.exam || {};
                    return [ex.title, ev.subject?.name, ex.gradeLevel != null ? `grade ${ex.gradeLevel}` : '']
                      .filter(Boolean).join(' ').toLowerCase().includes(q);
                  });
                  return (
                    <div
                      key={cell.key}
                      className={`exo-cal-cell${cell.inMonth ? '' : ' is-outside'}${cell.isToday ? ' is-today' : ''}${dayEvents.length ? ' has-events' : ''}`}
                      role="gridcell"
                      aria-label={`${cell.date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${dayEvents.length ? `, ${dayEvents.length} exam${dayEvents.length === 1 ? '' : 's'}` : ''}`}
                    >
                      <span className="exo-cal-day">{cell.day}</span>
                      <div className="exo-cal-events">
                        {dayEvents.slice(0, 2).map((ev) => {
                          const ex = ev.exam || {};
                          return (
                            <button
                              type="button"
                              key={ex._id || ev._id}
                              className={`exo-cal-event exo-cal-event--${examStatusTone(ex.status)}${ev.conflict ? ' is-conflict' : ''}`}
                              title={`${ex.title || 'Untitled exam'}${ev.subject?.name ? ` · ${ev.subject.name}` : ''}`}
                              onClick={() => ex._id && setSelectedExamId(ex._id)}
                            >
                              {ex.title || 'Untitled exam'}
                            </button>
                          );
                        })}
                        {dayEvents.length > 2 && (
                          <span className="exo-cal-more">+{dayEvents.length - 2} more</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="exo-card exo-agenda-card">
              <header className="exo-card__head">
                <div>
                  <h3 className="exo-card__title">Schedule</h3>
                  <p className="exo-card__sub">{monthLabel(calendarMonth)} · {calendarEvents.length} paper(s)</p>
                </div>
              </header>
              <div className="exo-agenda-list">
                {calendarLoading && calendarEvents.length === 0 ? (
                  <div className="exo-loading"><span className="spinner spinner-sm" /> Loading schedule…</div>
                ) : calendarEvents.length === 0 ? (
                  <div className="exo-empty-inline">No exams scheduled in this window.</div>
                ) : calendarEvents.map((ev, idx) => {
                  const ex = ev.exam || {};
                  const badge = dayBadge(ex.scheduledStart || ex.createdAt);
                  return (
                    <div key={ex._id || idx} className={`exo-agenda-item${ev.conflict ? ' is-conflict' : ''}`}>
                      <span className="exo-date-badge">
                        <strong>{badge.day}</strong>
                        <small>{badge.month}</small>
                      </span>
                      <div className="exo-list-copy">
                        <button type="button" className="exo-item-title" onClick={() => ex._id && setSelectedExamId(ex._id)}>
                          {ex.title || 'Untitled exam'}
                        </button>
                        <span className="exo-list-sub">
                          {ev.subject?.name || 'No subject'} · Grade {ex.gradeLevel}
                          {ex.scheduledStart ? ` · ${fmtDateTime(ex.scheduledStart)}` : ' · No start time'}
                          {ex.scheduledEnd ? ` → ${fmtTime(ex.scheduledEnd)}` : ''}
                        </span>
                        {ev.conflict && (
                          <span className="exo-conflict-text"><Icon name="alertTriangle" size={12} /> Overlaps with another paper for this grade.</span>
                        )}
                      </div>
                      <div className="exo-agenda-actions">
                        {statusChip(ex)}
                        <RowMenu title="Exam actions" items={examMenuItems(ex)} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'results' && (
        <section className="exam-ov-panel">
          <header className="exam-ov-panel__header">
            <div>
              <h2 className="exam-ov-panel__title">Results &amp; Publication</h2>
              <p className="exam-ov-panel__subtitle">Decide exactly when each paper's results become visible, and jump straight into a full results table.</p>
            </div>
          </header>

          <div className="exo-mini-stats" aria-label="Publication summary">
            {publicationStatCards.map((card) => (
              <button
                key={card.key || 'all'}
                type="button"
                className={`exo-mini-stat exo-mini-stat--${card.tone}${resultFilters.publication === card.key ? ' is-active' : ''}`}
                onClick={() => setResultFilter('publication', card.key)}
                aria-pressed={resultFilters.publication === card.key}
              >
                <span>{card.label}</span>
                <strong>{card.count}</strong>
              </button>
            ))}
          </div>

          <div className="exo-filterbar" role="search" aria-label="Filter publication results">
            <label className="exo-field exo-field--search">
              <span>Search</span>
              <div className="exo-input-icon">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  placeholder="Search exam title…"
                  aria-label="Search results"
                  value={resultFilters.q}
                  onChange={(e) => setResultFilter('q', e.target.value)}
                />
              </div>
            </label>
            <label className="exo-field">
              <span>Grade</span>
              <select aria-label="Filter results by grade" value={resultFilters.grade} onChange={(e) => setResultFilter('grade', e.target.value)}>
                <option value="">All grades</option>
                {gradeOptions.map((g) => <option key={g} value={g}>Grade {g}</option>)}
              </select>
            </label>
            <label className="exo-field">
              <span>Academic Year</span>
              <select aria-label="Filter results by academic year" value={resultFilters.academicYear} onChange={(e) => setResultFilter('academicYear', e.target.value)}>
                <option value="">All years</option>
                {(options.academicYears || []).map((y) => {
                  const value = y.name || y;
                  return <option key={value} value={value}>{value}</option>;
                })}
              </select>
            </label>
            <label className="exo-field">
              <span>Publication</span>
              <select aria-label="Filter by publication status" value={resultFilters.publication} onChange={(e) => setResultFilter('publication', e.target.value)}>
                {PUBLICATION_FILTER_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="exam-ov-btn exo-filter-clear"
              onClick={clearResultFilters}
              disabled={activeResultFilterCount === 0}
            >
              Clear{activeResultFilterCount > 0 ? ` (${activeResultFilterCount})` : ''}
            </button>
          </div>

          {resultsLoading && results.length === 0 ? (
            <div className="exo-loading exo-loading--panel"><span className="spinner" /></div>
          ) : visibleResults.length === 0 ? (
            <div className="exo-empty">
              <span className="exo-empty__icon"><Icon name="grad" size={24} /></span>
              <strong>No results match these filters</strong>
              <span>Adjust the publication state, grade or search term.</span>
              {activeResultFilterCount > 0 && (
                <button type="button" className="exam-ov-btn" onClick={clearResultFilters}>Clear filters</button>
              )}
            </div>
          ) : (
            <div className="exo-table-wrap">
              <table className="exo-table exo-table--results">
                <thead>
                  <tr>
                    <th>Exam</th>
                    <th>Publication</th>
                    <th>Release date</th>
                    <th>Exam status</th>
                    <th className="exo-th-actions"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleResults.map((item, idx) => {
                    const ex = item.exam || {};
                    return (
                      <tr key={ex._id || idx}>
                        <td>
                          <button type="button" className="exo-row-title" onClick={() => ex._id && setSelectedExamId(ex._id)}>
                            {ex.title || 'Untitled exam'}
                          </button>
                          <div className="exo-row-sub">
                            Grade {ex.gradeLevel}{ex.academicYear ? ` · ${ex.academicYear}` : ''}
                          </div>
                        </td>
                        <td>{publicationChip(item.publicationStatus)}</td>
                        <td className="exo-td-muted">{fmtDateTime(item.resultsReleasedAt || ex.resultsReleasedAt)}</td>
                        <td className="exo-td-muted">
                          {ex.status ? statusChip({ status: ex.status, scheduledStart: ex.scheduledStart }) : '—'}
                        </td>
                        <td className="exo-td-actions">
                          <div className="exo-row-actions">
                            <Link className="exo-quick-link" to={`${base}/exam-results/${ex._id}`}>
                              <Icon name="poll" size={12} /> View Results
                            </Link>
                            <RowMenu title="Result actions" items={resultMenuItems(item)} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeTab === 'insights' && (
        <section className="exam-ov-panel">
          <header className="exam-ov-panel__header">
            <div>
              <h2 className="exam-ov-panel__title">Assessment Insights</h2>
              <p className="exam-ov-panel__subtitle">Participation, averages and pass rates across papers — spot the strongest and weakest assessments quickly.</p>
            </div>
            <span className="exam-ov-chip exam-ov-chip--gray">{(insights.examSummaries || []).length} paper(s)</span>
          </header>

          <div className="exo-insight-kpis">
            <article className="exo-insight-kpi">
              <span className="exo-insight-kpi__label">Papers analysed</span>
              <strong className="exo-insight-kpi__value">{insightRows.length}</strong>
              <span className="exo-insight-kpi__hint">Matching current filters</span>
            </article>
            <article className="exo-insight-kpi">
              <span className="exo-insight-kpi__label">Total submissions</span>
              <strong className="exo-insight-kpi__value">{insightSummary.totalSubmitted}</strong>
              <span className="exo-insight-kpi__hint">Submitted scripts</span>
            </article>
            <article className="exo-insight-kpi">
              <span className="exo-insight-kpi__label">Below 50% pass</span>
              <strong className="exo-insight-kpi__value">{insightSummary.withSubs.filter((row) => row.passRate != null && Number(row.passRate) < 50).length}</strong>
              <span className="exo-insight-kpi__hint">Papers needing review</span>
            </article>
            <article className="exo-insight-kpi">
              <span className="exo-insight-kpi__label">Weighted pass rate</span>
              <strong className={`exo-insight-kpi__value${insightSummary.weightedPassRate != null && insightSummary.weightedPassRate < 50 ? ' is-danger' : ''}`}>
                {percentText(insightSummary.weightedPassRate)}
              </strong>
              <span className="exo-insight-kpi__hint">By submitted count</span>
            </article>
          </div>

          <div className="exo-filterbar" role="search" aria-label="Filter assessment insights">
            <label className="exo-field exo-field--search">
              <span>Search</span>
              <div className="exo-input-icon">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  placeholder="Search exam title…"
                  aria-label="Search assessment insights"
                  value={insightFilters.q}
                  onChange={(e) => setInsightFilter('q', e.target.value)}
                />
              </div>
            </label>
            <label className="exo-field">
              <span>Grade</span>
              <select aria-label="Filter insights by grade" value={insightFilters.grade} onChange={(e) => setInsightFilter('grade', e.target.value)}>
                <option value="">All grades</option>
                {gradeOptions.map((g) => <option key={g} value={g}>Grade {g}</option>)}
              </select>
            </label>
            <label className="exo-field">
              <span>Sort</span>
              <select aria-label="Sort insights" value={insightFilters.sort} onChange={(e) => setInsightFilter('sort', e.target.value)}>
                <option value="risk">Lowest pass rate first</option>
                <option value="top">Highest pass rate first</option>
                <option value="average">Highest average score</option>
                <option value="submitted">Most submissions</option>
                <option value="title">Title A–Z</option>
              </select>
            </label>
            <button
              type="button"
              className="exam-ov-btn exo-filter-clear"
              onClick={clearInsightFilters}
              disabled={activeInsightFilterCount === 0 && insightFilters.sort === 'risk'}
            >
              Clear{activeInsightFilterCount > 0 ? ` (${activeInsightFilterCount})` : ''}
            </button>
          </div>

          {insightsLoading && (insights.examSummaries || []).length === 0 ? (
            <div className="exo-loading exo-loading--panel"><span className="spinner" /></div>
          ) : insightRows.length === 0 ? (
            <div className="exo-empty">
              <span className="exo-empty__icon"><Icon name="chart" size={24} /></span>
              <strong>No assessment data available</strong>
              <span>Try a different grade or search term.</span>
              {activeInsightFilterCount > 0 && (
                <button type="button" className="exam-ov-btn" onClick={clearInsightFilters}>Clear filters</button>
              )}
            </div>
          ) : (
            <>
              <div className="exo-table-wrap">
                <table className="exo-table exo-table--insights">
                  <thead>
                    <tr>
                      <th>Exam</th>
                      <th>Grade</th>
                      <th>Questions</th>
                      <th>Submitted</th>
                      <th>Average</th>
                      <th>Pass mark</th>
                      <th>Pass rate</th>
                      <th className="exo-th-actions"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {insightRows.map((row, idx) => {
                      const rate = row.passRate == null ? null : Number(row.passRate);
                      const rateTone = passRateTone(rate);
                      return (
                        <tr key={row.examId || idx}>
                          <td>
                            <button
                              type="button"
                              className="exo-row-title"
                              onClick={() => row.examId && setSelectedExamId(row.examId)}
                            >
                              {row.title || 'Untitled exam'}
                            </button>
                          </td>
                          <td>{row.gradeLevel ?? '—'}</td>
                          <td>{row.questionCount ?? 0}</td>
                          <td>{row.submittedCount ?? 0}</td>
                          <td>{percentText(row.averageScore)}</td>
                          <td>{row.passMark == null ? '—' : `${row.passMark}%`}</td>
                          <td>
                            <div className="exo-pass-cell">
                              <span className={`exam-ov-chip exam-ov-chip--${rateTone}`}>{percentText(row.passRate)}</span>
                              <div className="exo-meter exo-meter--wide" aria-hidden="true">
                                <span
                                  className={`exo-meter__fill--${rateTone}`}
                                  style={{ width: `${rate == null ? 0 : Math.max(0, Math.min(100, rate))}%` }}
                                />
                              </div>
                            </div>
                          </td>
                          <td className="exo-td-actions">
                            <RowMenu title="Insight actions" items={insightMenuItems(row)} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="exo-insight-rank-grid">
                <article className="exo-card" aria-label="Highest pass rate">
                  <header className="exo-card__head">
                    <div>
                      <h3 className="exo-card__title">Highest pass rate</h3>
                      <p className="exo-card__sub">Papers where students are thriving</p>
                    </div>
                  </header>
                  <div className="exo-rank-list">
                    {highestInsight.length === 0 && <div className="exo-empty-inline">No graded submissions yet.</div>}
                    {highestInsight.map((row, idx) => {
                      const rate = Number(row.passRate || 0);
                      const tone = passRateTone(rate);
                      return (
                        <div className={`exo-rank-item exo-rank-item--${tone}`} key={row.examId || idx}>
                          <span className={`exo-rank-no exo-rank-no--${tone}`}>{idx + 1}</span>
                          <div className="exo-rank-copy">
                            <div className="exo-rank-top">
                              <strong>{row.title}</strong>
                              <span className={`exo-rank-rate exo-rank-rate--${tone}`}>{percentText(row.passRate)}</span>
                            </div>
                            <div className="exo-rank-meta">
                              <span className={`exo-rank-flag exo-rank-flag--${tone}`}>{passRateLevel(rate)}</span>
                              <span className="exo-rank-meta__text">{insightMeta(row)}</span>
                            </div>
                            <div className="exo-meter exo-meter--wide" aria-hidden="true">
                              <span
                                className={`exo-meter__fill--${tone}`}
                                style={{ width: `${Math.max(0, Math.min(100, rate))}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
                <article className="exo-card" aria-label="Priority support">
                  <header className="exo-card__head">
                    <div>
                      <h3 className="exo-card__title">Priority support</h3>
                      <p className="exo-card__sub">
                        Papers below {PRIORITY_PASS_RATE_CEILING}% pass rate to review first
                      </p>
                    </div>
                  </header>
                  <div className="exo-rank-list">
                    {priorityInsight.length === 0 && (
                      <div className="exo-empty-inline">
                        No papers below {PRIORITY_PASS_RATE_CEILING}% pass rate — nothing urgent to review.
                      </div>
                    )}
                    {priorityInsight.map((row, idx) => {
                      const rate = Number(row.passRate || 0);
                      const tone = passRateTone(rate);
                      const detail = insightGapText(row);
                      return (
                        <div className={`exo-rank-item exo-rank-item--${tone}`} key={row.examId || idx}>
                          <span className={`exo-rank-no exo-rank-no--${tone}`}>{idx + 1}</span>
                          <div className="exo-rank-copy">
                            <div className="exo-rank-top">
                              <strong>{row.title}</strong>
                              <span className={`exo-rank-rate exo-rank-rate--${tone}`}>{percentText(row.passRate)}</span>
                            </div>
                            <div className="exo-rank-meta">
                              <span className={`exo-rank-flag exo-rank-flag--${tone}`}>{passRateLevel(rate)}</span>
                              <span className="exo-rank-meta__text">{insightMeta(row)}</span>
                            </div>
                            {detail && <span className="exo-rank-detail">{detail}</span>}
                            <div className="exo-meter exo-meter--wide" aria-hidden="true">
                              <span
                                className={`exo-meter__fill--${tone}`}
                                style={{ width: `${Math.max(0, Math.min(100, rate))}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === 'proctor' && (
        <ExamMonitor
          examId={proctorExamId}
          exams={exams.exams || []}
          examsLoading={examsLoading}
          onExamChange={setProctorExamId}
        />
      )}

      {activeTab === 'print' && (
        <div className="exam-ov-page" style={{ gap: 20 }}>
          <section className="exam-ov-panel no-print">
            <header className="exam-ov-panel__header">
              <div>
                <h2 className="exam-ov-panel__title">Print Class Results</h2>
                <p className="exam-ov-panel__subtitle">
                  Choose an exam from {academicYearCur} and one or more sections. Each selected section prints as its own sheet, never mixed together.
                </p>
              </div>
              {printSectionReports.length > 0 && (
                <button type="button" className="exam-ov-btn" onClick={doPrint}>
                  <Icon name="printer" size={14} /> Print Class Sheet
                </button>
              )}
            </header>
            <div style={{ padding: '20px 26px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
              <div className="exam-ov-filter" style={{ minWidth: 320 }}>
                <span className="exam-ov-filter__label">Exam (current academic year)</span>
                <select
                  className="exam-ov-filter__select"
                  aria-label="Exam to print"
                  value={printExam}
                  disabled={printExamsLoading}
                  onChange={e => {
                    setPrintExam(e.target.value);
                    setPrintSelectedSections([]);
                    setPrintError('');
                  }}
                >
                  <option value="">
                    {printExamsLoading
                      ? 'Loading exams…'
                      : printExams.length === 0
                        ? 'No exams in current academic year'
                        : 'Select Exam'}
                  </option>
                  {printExams.map(ex => (
                    <option key={ex._id} value={ex._id}>{printExamLabel(ex)}</option>
                  ))}
                </select>
              </div>
              <div className="exam-ov-filter" style={{ minWidth: 260 }}>
                <span className="exam-ov-filter__label">Sections to print</span>
                {!printExam ? (
                  <span className="exam-ov-filter__hint" style={{ display: 'block', paddingTop: 6 }}>Select Exam first</span>
                ) : printLoading ? (
                  <span className="exam-ov-filter__hint" style={{ display: 'block', paddingTop: 6 }}>Loading sections…</span>
                ) : printSections.length === 0 ? (
                  <span className="exam-ov-filter__hint" style={{ display: 'block', paddingTop: 6 }}>No sections with submissions</span>
                ) : (
                  <div role="group" aria-label="Sections to print" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', paddingTop: 4 }}>
                    {printSections.map(section => (
                      <label
                        key={section}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 10px',
                          borderRadius: 8,
                          border: printSelectedSections.includes(section) ? '1px solid #3b82f6' : '1px solid rgba(148,163,184,0.35)',
                          background: printSelectedSections.includes(section) ? 'rgba(59,130,246,0.12)' : 'transparent',
                          cursor: 'pointer',
                          fontSize: 13,
                          fontWeight: 600
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={printSelectedSections.includes(section)}
                          onChange={() => togglePrintSection(section)}
                        />
                        Section {section}
                      </label>
                    ))}
                    {printSections.length > 1 && (
                      <button
                        type="button"
                        className="exam-ov-btn"
                        onClick={() => setPrintSelectedSections(allPrintSectionsSelected ? [] : [...printSections])}
                      >
                        {allPrintSectionsSelected ? 'Clear all' : 'Select all'}
                      </button>
                    )}
                  </div>
                )}
              </div>
              {printExam && (
                <div className="exam-ov-filter">
                  <span className="exam-ov-filter__label">Grade</span>
                  <span className="exam-ov-chip exam-ov-chip--blue">Grade {printGrade ?? '—'}</span>
                </div>
              )}
            </div>
          </section>

          {printError && (
            <section className="exam-ov-panel no-print">
              <div className="exam-ov-empty" style={{ color: '#f87171' }}>{printError}</div>
            </section>
          )}

          {printLoading && (
            <section className="exam-ov-panel no-print"><div className="spinner" /></section>
          )}

          {!printLoading && !printError && printExam && printExamResults.length === 0 && (
            <section className="exam-ov-panel no-print">
              <div className="exam-ov-empty">No submitted results for this exam yet.</div>
            </section>
          )}

          {!printLoading && !printError && printExam && printExamResults.length > 0 && printSections.length === 0 && (
            <section className="exam-ov-panel no-print">
              <div className="exam-ov-empty">Submissions for this exam do not match its grade level.</div>
            </section>
          )}

          {printSectionReports.length > 0 && (
            <div className="exam-ov-panel print-area" style={{ background: '#fff', color: '#111', border: 'none', boxShadow: 'none' }}>
              {printSectionReports.map(({ section, rows, stats }, blockIndex) => (
                <section
                  key={section}
                  className="print-section-block"
                  data-testid={`print-section-${section}`}
                >
                  <div style={{ padding: '40px 40px 24px', textAlign: 'center' }}>
                    <h2 style={{ color: '#111', fontSize: 28, fontWeight: 800, margin: 0 }}>{session?.school_name || 'EduOS'}</h2>
                    <p style={{ color: '#222', fontSize: 18, fontWeight: 600, marginTop: 10, marginBottom: 0 }}>
                      {printSubjectName ? `${printSubjectName} — ` : ''}{printSelectedExam?.title || 'Exam'}
                    </p>
                    <p style={{ color: '#444', fontSize: 15, marginTop: 6 }}>
                      Grade {printGrade}{section ? ` · Section ${section}` : ''}
                      {' · '}Pass mark {stats.passMarkRaw != null && stats.maxMarks != null
                        ? `${fmtMark(stats.passMarkRaw)} / ${fmtMark(stats.maxMarks)}`
                        : '—'}
                      {stats.passMark != null ? ` (${fmtMark(stats.passMark)}%)` : ''}
                    </p>
                    <p style={{ color: '#666', fontSize: 13, marginTop: 4 }}>
                      {currentAcademicYear ? `Academic Year ${currentAcademicYear} · ` : ''}Generated on {new Date().toLocaleDateString()}
                      {printSectionReports.length > 1 ? ` · Sheet ${blockIndex + 1} of ${printSectionReports.length}` : ''}
                    </p>
                  </div>

                  <div className="print-summary">
                    <article className="print-stat" style={{ '--stat-accent': '#2563eb', '--stat-bg': '#eff6ff' }}>
                      <div className="print-stat__label">Students Sat</div>
                      <div className="print-stat__value" data-testid={`print-stat-sat-${section}`}>{stats.total}</div>
                      <div className="print-stat__hint">Submitted scripts</div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': '#16a34a', '--stat-bg': '#f0fdf4' }}>
                      <div className="print-stat__label">Passed</div>
                      <div className="print-stat__value" data-testid={`print-stat-passed-${section}`}>{stats.passed ?? '—'}</div>
                      <div className="print-stat__hint">{stats.passMark != null ? `Score ≥ ${stats.passMark}%` : 'Pass mark unavailable'}</div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': '#dc2626', '--stat-bg': '#fef2f2' }}>
                      <div className="print-stat__label">Failed</div>
                      <div className="print-stat__value" data-testid={`print-stat-failed-${section}`}>{stats.failed ?? '—'}</div>
                      <div className="print-stat__hint">{stats.passMark != null ? `Score < ${stats.passMark}%` : 'Pass mark unavailable'}</div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': stats.passRate != null && stats.passRate >= 50 ? '#16a34a' : '#d97706', '--stat-bg': stats.passRate != null && stats.passRate >= 50 ? '#f0fdf4' : '#fffbeb' }}>
                      <div className="print-stat__label">Pass Rate</div>
                      <div className="print-stat__value" data-testid={`print-stat-pass-rate-${section}`}>{fmtRate(stats.passRate)}</div>
                      <div className="print-stat__hint">{stats.scored ? `${stats.passed ?? 0} of ${stats.scored} passed` : 'No scored scripts'}</div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': '#dc2626', '--stat-bg': '#fef2f2' }}>
                      <div className="print-stat__label">Fail Rate</div>
                      <div className="print-stat__value" data-testid={`print-stat-fail-rate-${section}`}>{fmtRate(stats.failRate)}</div>
                      <div className="print-stat__hint">{stats.scored ? `${stats.failed ?? 0} of ${stats.scored} failed` : 'No scored scripts'}</div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': '#7c3aed', '--stat-bg': '#f5f3ff' }}>
                      <div className="print-stat__label">Average Score</div>
                      <div className="print-stat__value" data-testid={`print-stat-average-${section}`}>{fmtRate(stats.average)}</div>
                      <div className="print-stat__hint">
                        Highest {fmtRate(stats.highest)} · Lowest {fmtRate(stats.lowest)}
                      </div>
                    </article>
                    <article className="print-stat" style={{ '--stat-accent': '#d97706', '--stat-bg': '#fffbeb' }}>
                      <div className="print-stat__label">Pass Mark</div>
                      <div className="print-stat__value" data-testid={`print-stat-pass-mark-${section}`}>
                        {stats.passMarkRaw != null && stats.maxMarks != null
                          ? `${fmtMark(stats.passMarkRaw)} / ${fmtMark(stats.maxMarks)}`
                          : '—'}
                      </div>
                      <div className="print-stat__hint">
                        {stats.passMark != null ? `${fmtMark(stats.passMark)}% threshold` : 'Unavailable'} · out of {stats.maxMarks != null ? fmtMark(stats.maxMarks) : '—'}
                      </div>
                    </article>
                  </div>

                  <div style={{ padding: '0 40px 40px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#1e293b' }}>
                          <th style={{ textAlign: 'left', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>#</th>
                          <th style={{ textAlign: 'left', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>Student Name</th>
                          <th style={{ textAlign: 'left', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>Student ID</th>
                          <th style={{ textAlign: 'center', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>Score (%)</th>
                          <th style={{ textAlign: 'center', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>Correct Answers</th>
                          <th style={{ textAlign: 'center', padding: '11px 14px', border: '1px solid #1e293b', color: '#fff', fontSize: 13 }}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => {
                          const scoreNum = r.score != null && Number.isFinite(Number(r.score)) ? Number(r.score) : null;
                          const pct = scoreNum != null ? Math.round(scoreNum) : null;
                          const isPass = scoreNum != null && stats.passMark != null ? scoreNum >= stats.passMark : null;
                          const rowBg = isPass === true ? '#f0fdf4' : isPass === false ? '#fef2f2' : '#fff';
                          return (
                            <tr key={r.sessionId || r.studentId || i} style={{ background: rowBg }}>
                              <td style={{ padding: '10px 14px', border: '1px solid #dee2e6', color: '#111', background: rowBg }}>{i + 1}</td>
                              <td style={{ padding: '10px 14px', border: '1px solid #dee2e6', color: '#111', fontWeight: 600, background: rowBg }}>{r.studentName || '—'}</td>
                              <td style={{ padding: '10px 14px', border: '1px solid #dee2e6', color: '#111', background: rowBg }}>{r.studentId || '—'}</td>
                              <td style={{ padding: '10px 14px', border: '1px solid #dee2e6', textAlign: 'center', background: rowBg }}>
                                <span
                                  className="print-score-badge"
                                  style={{
                                    background: isPass === true ? '#dcfce7' : isPass === false ? '#fee2e2' : '#f1f5f9',
                                    color: isPass === true ? '#166534' : isPass === false ? '#991b1b' : '#334155'
                                  }}
                                >
                                  {pct != null ? `${pct}%` : '—'}
                                </span>
                              </td>
                              <td
                                data-testid={`print-correct-${r.studentId || i}`}
                                style={{ padding: '10px 14px', border: '1px solid #dee2e6', color: '#111', textAlign: 'center', fontWeight: 700, background: rowBg }}
                              >
                                {r.correctCount != null && r.questionCount != null
                                  ? `${r.correctCount} / ${r.questionCount}`
                                  : '—'}
                              </td>
                              <td style={{ padding: '10px 14px', border: '1px solid #dee2e6', color: '#111', textAlign: 'center', background: rowBg }}>
                                {r.status === 'submitted' ? 'Submitted' : (r.status || 'Submitted')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
            </div>
          )}

          {!printLoading && !printError && printExam && printSelectedSections.length > 0 && printSectionReports.length === 0 && printExamResults.length > 0 && (
            <section className="exam-ov-panel no-print"><div className="exam-ov-empty">No results found for the selected section(s).</div></section>
          )}

          <style>{`
            .print-area { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .print-section-block { background: #fff; color: #111; }
            .print-section-block + .print-section-block { border-top: 1px dashed #cbd5e1; }
            .print-summary {
              display: grid;
              grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
              gap: 12px;
              margin: 0 40px 24px;
            }
            .print-stat {
              border: 1px solid #dbe3ee;
              border-top: 4px solid var(--stat-accent, #64748b);
              border-radius: 10px;
              padding: 12px 14px;
              background: var(--stat-bg, #f8fafc);
              break-inside: avoid;
            }
            .print-stat__label {
              font-size: 11px;
              text-transform: uppercase;
              letter-spacing: .05em;
              color: #475569;
              font-weight: 700;
            }
            .print-stat__value {
              font-size: 22px;
              font-weight: 800;
              margin-top: 4px;
              color: var(--stat-accent, #111);
              line-height: 1.1;
            }
            .print-stat__hint {
              font-size: 11px;
              color: #64748b;
              margin-top: 3px;
            }
            .print-score-badge {
              display: inline-block;
              min-width: 52px;
              padding: 3px 10px;
              border-radius: 999px;
              font-size: 13px;
              font-weight: 800;
            }
            @media print {
              html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
              /* Drop the app shell from the print flow so the sheet paginates
                 normally across pages; keeping only the branch that contains
                 the print area also removes blank leading pages. */
              body *:not(:has(.print-area)):not(.print-area):not(.print-area *) {
                display: none !important;
              }
              .shell, .shell-main, .shell-content, .exam-ov-page {
                display: block !important;
                grid-template-columns: none !important;
                margin: 0 !important;
                padding: 0 !important;
                gap: 0 !important;
                width: 100% !important;
                max-width: none !important;
                min-height: 0 !important;
                height: auto !important;
                overflow: visible !important;
                background: #fff !important;
              }
              .print-area {
                position: static !important;
                width: 100% !important;
                display: block !important;
                margin: 0 !important;
                border: none !important;
                box-shadow: none !important;
                background: #fff !important;
                color: #111 !important;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              .print-area * {
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              .no-print { display: none !important; }
              .print-section-block + .print-section-block {
                border-top: none !important;
                break-before: page;
                page-break-before: always;
              }
              .print-area thead { display: table-header-group; }
              .print-area tr, .print-stat { break-inside: avoid; page-break-inside: avoid; }
              @page { margin: 12mm; }
            }
          `}</style>
        </div>
      )}

      {selectedExamId && <ExamDetailDrawer examId={selectedExamId} onClose={() => setSelectedExamId(null)} />}

      <Modal
        open={!!releaseDialog}
        onClose={() => { if (!releaseDialog?.saving) setReleaseDialog(null); }}
        title={releaseDialog ? `Schedule results — ${releaseDialog.exam?.title || 'Exam'}` : 'Schedule results'}
        footer={releaseDialog ? (
          <>
            <button type="button" className="exam-ov-btn" onClick={() => setReleaseDialog(null)} disabled={releaseDialog.saving}>
              Cancel
            </button>
            <button type="button" className="exam-ov-btn exam-ov-btn--primary" onClick={submitReleaseDialog} disabled={releaseDialog.saving}>
              <Icon name={releaseDialog.value ? 'calendar' : 'x'} size={14} />
              {releaseDialog.saving ? 'Saving…' : releaseDialog.value ? 'Save publication' : 'Keep results hidden'}
            </button>
          </>
        ) : null}
      >
        {releaseDialog && (
          <form className="exo-release-form" onSubmit={(e) => { e.preventDefault(); submitReleaseDialog(); }}>
            <p className="exo-release-form__intro">
              Choose when results for <strong>{releaseDialog.exam?.title}</strong> become visible to students and parents.
            </p>
            <label className="exo-field">
              <span>Release date &amp; time</span>
              <input
                type="datetime-local"
                value={releaseDialog.value}
                onChange={(e) => setReleaseDialog(prev => (prev ? { ...prev, value: e.target.value } : prev))}
                disabled={releaseDialog.saving}
                aria-label="Release date and time"
              />
            </label>
            <p className="exo-release-form__hint">
              Set a future date to schedule publication, or leave it empty to hide results again.
            </p>
          </form>
        )}
      </Modal>
    </div>
  );
}
