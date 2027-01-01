import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { EmptyState, ErrorState, Spinner } from '../../components/ui/States';
import { useRoleFlags } from '../../utils/portal';
import { P } from '../../auth/permissions';
import ScheduleGrid from '../../components/timetable/ScheduleGrid';
import LessonDialog from '../../components/timetable/LessonDialog';
import TimetableSetupDialog from '../../components/timetable/TimetableSetupDialog';
import CopyTimetableDialog from '../../components/timetable/CopyTimetableDialog';
import BulkScheduleDialog from '../../components/timetable/BulkScheduleDialog';
import IssuesPanel from '../../components/timetable/IssuesPanel';
import {
  DAY_NAMES, buildEntryMap, buildIssueMap, dayName, downloadBlob, emptyForm, filterEntries,
  formFromEntry, formatDate, formatDateTime, lessonPeriods, statusMeta
} from '../../components/timetable/timetableUtils';
import '../pages.css';
import './Timetable.css';

const VALID_VIEWS = ['week', 'day', 'compact', 'teacher', 'room', 'issues'];
const VIEW_OPTIONS = [
  { key: 'week', label: 'Weekly grid', icon: 'grid' },
  { key: 'day', label: 'Daily', icon: 'calendar' },
  { key: 'compact', label: 'Compact', icon: 'layers' },
  { key: 'teacher', label: 'Teacher', icon: 'user' },
  { key: 'room', label: 'Room', icon: 'building' },
  { key: 'issues', label: 'Issues', icon: 'alertTriangle' }
];

const INITIAL_OPTIONS_STATE = { data: null, loading: true, error: '' };
const INITIAL_CLASS_STATE = { data: null, loading: false, refreshing: false, error: '' };

function optionsReducer(state, action) {
  if (action.type === 'start') return { ...state, loading: !state.data, error: '' };
  if (action.type === 'success') return { data: action.data, loading: false, error: '' };
  if (action.type === 'error') return { ...state, loading: false, error: action.error };
  return state;
}

function classReducer(state, action) {
  if (action.type === 'start') {
    return {
      data: action.refresh ? state.data : null,
      loading: !action.refresh,
      refreshing: !!action.refresh,
      error: ''
    };
  }
  if (action.type === 'success') {
    return { data: action.data, loading: false, refreshing: false, error: '' };
  }
  if (action.type === 'error') {
    return { ...state, loading: false, refreshing: false, error: action.error };
  }
  if (action.type === 'clear') return INITIAL_CLASS_STATE;
  return state;
}

function apiError(err) {
  return err?.response?.data?.error || err?.message || 'Something went wrong. Please try again.';
}

function uniqueOptions(entries, idKey, labelKey) {
  const map = new Map();
  for (const entry of entries || []) {
    const id = entry[idKey];
    if (!id) continue;
    if (!map.has(String(id))) map.set(String(id), { id: String(id), label: entry[labelKey] || String(id) });
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function SummaryCard({ icon, label, value, hint, tone = 'blue', onClick }) {
  const body = (
    <>
      <span className={`tt-stat-icon is-${tone}`} aria-hidden="true"><Icon name={icon} size={18} /></span>
      <span className="tt-stat-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        {hint && <small>{hint}</small>}
      </span>
    </>
  );
  if (onClick) {
    return <button type="button" className="tt-stat-card is-clickable" onClick={onClick}>{body}</button>;
  }
  return <div className="tt-stat-card">{body}</div>;
}

function ConfirmDialog({ state, onClose }) {
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const confirm = async () => {
    setBusy(true);
    try {
      await state.onConfirm();
    } finally {
      setBusy(false);
    }
  };
  const footer = (
    <div className="tt-modal-actions">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button
        type="button"
        className={`btn ${state.tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
        onClick={confirm}
        disabled={busy}
      >
        {busy ? 'Working…' : (state.confirmLabel || 'Confirm')}
      </button>
    </div>
  );
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={state.title} maxWidth={520} footer={footer}>
      <div className={`tt-confirm-body is-${state.tone || 'primary'}`}>
        <span className="tt-confirm-icon"><Icon name={state.tone === 'danger' ? 'alertTriangle' : 'helpCircle'} size={24} /></span>
        <p>{state.message}</p>
      </div>
    </Modal>
  );
}

function StatStrip({ items }) {
  return (
    <div className="tt-mini-stats">
      {items.map((item) => (
        <div key={item.label} className="tt-mini-stat">
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

export default function AdminTimetable() {
  const flags = useRoleFlags();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRef = useRef({
    year: searchParams.get('year') || '',
    grade: searchParams.get('grade') || '',
    section: searchParams.get('section') || '',
    stream: searchParams.get('stream') || '',
    view: searchParams.get('view') || '',
    day: searchParams.get('day') || ''
  });

  const [optionsState, dispatchOptions] = useReducer(optionsReducer, INITIAL_OPTIONS_STATE);
  const [classState, dispatchClass] = useReducer(classReducer, INITIAL_CLASS_STATE);
  const [selection, setSelection] = useState({ yearId: '', grade: '', section: '', stream: '' });
  const [view, setView] = useState('week');
  const [day, setDay] = useState(0);
  const [filters, setFilters] = useState({ q: '', subjectId: '', teacherId: '', roomId: '', conflictOnly: false });
  const [notice, setNotice] = useState(null);
  const [actionError, setActionError] = useState('');
  const [confirmState, setConfirmState] = useState(null);

  const [lessonDialog, setLessonDialog] = useState(null);
  const [lessonKey, setLessonKey] = useState(0);
  const [lessonSaving, setLessonSaving] = useState(false);
  const [lessonError, setLessonError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  const [setupState, setSetupState] = useState(null);
  const [setupSaving, setSetupSaving] = useState(false);
  const [setupError, setSetupError] = useState('');

  const [copyOpen, setCopyOpen] = useState(false);
  const [copyPreview, setCopyPreview] = useState(null);
  const [copyPreviewing, setCopyPreviewing] = useState(false);
  const [copySaving, setCopySaving] = useState(false);
  const [copyError, setCopyError] = useState('');

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkError, setBulkError] = useState('');

  const [publishing, setPublishing] = useState(false);
  const [teacherView, setTeacherView] = useState({ id: '', data: null, loading: false, error: '' });
  const [roomView, setRoomView] = useState({ id: '', data: null, loading: false, error: '' });

  const options = optionsState.data;
  const classData = classState.data;
  const config = classData?.config || options?.config;
  const context = classData?.context || null;
  const canEdit = flags.can(P.TIMETABLE_EDIT);
  const canManagePeriods = flags.can(P.PERIODS_MANAGE);
  const canExport = flags.can(P.REPORTS_EXPORT);
  const status = statusMeta(context?.status || 'none');

  const fetchOptions = useCallback(async (yearId) => {
    dispatchOptions({ type: 'start' });
    try {
      const response = await api.get('/admin/timetable/options', {
        params: { academicYearId: yearId || undefined }
      });
      dispatchOptions({ type: 'success', data: response.data });
      return response.data;
    } catch (err) {
      dispatchOptions({ type: 'error', error: apiError(err) });
      return null;
    }
  }, []);

  const fetchClass = useCallback(async (params, { refresh = false } = {}) => {
    dispatchClass({ type: 'start', refresh });
    try {
      const response = await api.get('/admin/timetable/class', { params });
      dispatchClass({ type: 'success', data: response.data });
      return response.data;
    } catch (err) {
      dispatchClass({ type: 'error', error: apiError(err) });
      return null;
    }
  }, []);

  const syncUrl = useCallback((patch) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value === '' || value === null || value === undefined) next.delete(key);
        else next.set(key, String(value));
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    let active = true;
    (async () => {
      const data = await fetchOptions(initialRef.current.year || undefined);
      if (!active || !data) return;
      const classes = data.classes || [];
      let grade = initialRef.current.grade;
      let section = initialRef.current.section;
      let stream = initialRef.current.stream;
      if (grade && !section) {
        const match = classes.find((row) => String(row.gradeLevel) === String(grade));
        section = match?.section || '';
        stream = stream || match?.stream || '';
      }
      const yearId = initialRef.current.year || data.currentAcademicYearId || '';
      setSelection({ yearId, grade, section, stream });
      setView(VALID_VIEWS.includes(initialRef.current.view) ? initialRef.current.view : 'week');
      setDay(Number(initialRef.current.day) || 0);
      if (grade) {
        fetchClass({
          academicYearId: yearId,
          gradeLevel: grade,
          section,
          stream
        });
      }
    })();
    return () => { active = false; };
  }, [fetchClass, fetchOptions]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 5200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const classes = useMemo(() => options?.classes || [], [options]);
  const years = options?.academicYears || [];
  const selectedYear = years.find((year) => String(year._id) === String(selection.yearId));
  const gradeOptions = useMemo(
    () => [...new Set(classes.map((row) => Number(row.gradeLevel)))].sort((a, b) => a - b),
    [classes]
  );
  const sectionOptions = useMemo(
    () => [...new Set(classes.filter((row) => String(row.gradeLevel) === String(selection.grade)).map((row) => row.section))]
      .sort((a, b) => String(a).localeCompare(String(b))),
    [classes, selection.grade]
  );
  const selectedClassRow = useMemo(
    () => classes.find((row) => (
      String(row.gradeLevel) === String(selection.grade)
      && String(row.section) === String(selection.section)
    )),
    [classes, selection.grade, selection.section]
  );
  const classStream = selectedClassRow?.stream || selection.stream || '';

  const issuesByEntryId = useMemo(() => buildIssueMap(classData?.issues || []), [classData]);
  const entriesWithIssues = useMemo(
    () => (classData?.entries || []).map((entry) => ({ ...entry, _hasIssue: issuesByEntryId.has(entry._id) })),
    [classData, issuesByEntryId]
  );
  const filteredEntries = useMemo(() => filterEntries(entriesWithIssues, filters), [entriesWithIssues, filters]);
  const subjectFilters = useMemo(() => uniqueOptions(classData?.entries, 'subjectId', 'subjectName'), [classData]);
  const teacherFilters = useMemo(() => uniqueOptions(classData?.entries, 'teacherId', 'teacherName'), [classData]);
  const roomFilters = useMemo(() => uniqueOptions(classData?.entries, 'roomId', 'room'), [classData]);
  const activeFilterCount = [filters.q, filters.subjectId, filters.teacherId, filters.roomId, filters.conflictOnly]
    .filter(Boolean).length;
  const configDays = config?.days || [];
  const firstDay = configDays.length ? DAY_NAMES.indexOf(configDays[0]) + 1 : 1;
  const activeDay = configDays.includes(dayName(day)) ? day : firstDay;
  const teachingPeriods = lessonPeriods(config);
  const issueCount = (classData?.issueCounts?.error || 0) + (classData?.issueCounts?.warning || 0);

  const teacherIssuesByEntryId = useMemo(
    () => buildIssueMap(teacherView.data?.issues || []),
    [teacherView.data]
  );
  const roomIssuesByEntryId = useMemo(
    () => buildIssueMap(roomView.data?.issues || []),
    [roomView.data]
  );

  const handleYearChange = (yearId) => {
    setSelection((current) => ({ ...current, yearId }));
    dispatchClass({ type: 'clear' });
    syncUrl({ year: yearId });
    if (selection.grade) {
      fetchClass({
        academicYearId: yearId,
        gradeLevel: selection.grade,
        section: selection.section,
        stream: selection.stream
      });
    }
    if (view === 'teacher' && teacherView.id) loadTeacher(teacherView.id, yearId);
    if (view === 'room' && roomView.id) loadRoom(roomView.id, yearId);
  };

  const handleGradeChange = (grade) => {
    const sections = classes.filter((row) => String(row.gradeLevel) === String(grade));
    const nextSection = sections[0]?.section || '';
    const nextStream = sections.find((row) => String(row.section) === String(nextSection))?.stream || '';
    setSelection((current) => ({ ...current, grade, section: nextSection, stream: nextStream }));
    dispatchClass({ type: 'clear' });
  };

  const handleSectionChange = (section) => {
    const match = classes.find((row) => (
      String(row.gradeLevel) === String(selection.grade) && String(row.section) === String(section)
    ));
    setSelection((current) => ({ ...current, section, stream: match?.stream || '' }));
    dispatchClass({ type: 'clear' });
  };

  const loadClass = async () => {
    setActionError('');
    if (!selection.grade) {
      setActionError('Choose a grade before loading a timetable.');
      return;
    }
    if (sectionOptions.length && !selection.section) {
      setActionError('Choose a section before loading a timetable.');
      return;
    }
    const params = {
      academicYearId: selection.yearId,
      gradeLevel: selection.grade,
      section: selection.section,
      stream: classStream
    };
    const data = await fetchClass(params);
    if (data) {
      syncUrl({
        year: selection.yearId,
        grade: selection.grade,
        section: selection.section,
        stream: classStream,
        view
      });
    }
  };

  const refreshClass = useCallback(async () => {
    if (!classData?.context) return;
    await fetchClass({
      academicYearId: classData.context.academicYearId,
      gradeLevel: classData.context.gradeLevel,
      section: classData.context.section,
      stream: classData.context.stream
    }, { refresh: true });
  }, [classData, fetchClass]);

  const loadTeacher = useCallback(async (teacherId, yearId = selection.yearId) => {
    if (!teacherId) return;
    setTeacherView((current) => ({ ...current, id: teacherId, loading: true, error: '' }));
    try {
      const response = await api.get(`/admin/timetable/teacher/${teacherId}`, {
        params: { academicYearId: yearId || undefined }
      });
      setTeacherView({ id: teacherId, data: response.data, loading: false, error: '' });
    } catch (err) {
      setTeacherView({ id: teacherId, data: null, loading: false, error: apiError(err) });
    }
  }, [selection.yearId]);

  const loadRoom = useCallback(async (roomId, yearId = selection.yearId) => {
    if (!roomId) return;
    setRoomView((current) => ({ ...current, id: roomId, loading: true, error: '' }));
    try {
      const response = await api.get(`/admin/timetable/room/${roomId}`, {
        params: { academicYearId: yearId || undefined }
      });
      setRoomView({ id: roomId, data: response.data, loading: false, error: '' });
    } catch (err) {
      setRoomView({ id: roomId, data: null, loading: false, error: apiError(err) });
    }
  }, [selection.yearId]);

  const chooseTeacher = (teacherId) => {
    if (!teacherId) {
      setTeacherView({ id: '', data: null, loading: false, error: '' });
      return;
    }
    loadTeacher(teacherId);
  };

  const chooseRoom = (roomId) => {
    if (!roomId) {
      setRoomView({ id: '', data: null, loading: false, error: '' });
      return;
    }
    loadRoom(roomId);
  };

  const changeView = (next) => {
    setView(next);
    syncUrl({ view: next });
    if (next === 'teacher' && !teacherView.id && options?.teachers?.[0]) {
      loadTeacher(options.teachers[0]._id);
    }
    if (next === 'room' && !roomView.id && options?.rooms?.[0]) {
      loadRoom(options.rooms[0]._id);
    }
  };

  const firstEmptySlot = () => {
    if (!classData || !config) return null;
    const map = buildEntryMap(classData.entries);
    for (const period of teachingPeriods) {
      for (const name of configDays) {
        const number = DAY_NAMES.indexOf(name) + 1;
        if (!map.has(`${number}|${Number(period.number)}`)) return { day: number, period: Number(period.number) };
      }
    }
    return null;
  };

  const openCreate = (slot = null, preset = {}) => {
    if (!classData || !config) return;
    setLessonKey((key) => key + 1);
    setLessonError('');
    setFieldErrors({});
    setLessonDialog({
      mode: 'create',
      entry: null,
      initialForm: {
        ...emptyForm(config, {
          ...classData.context,
          stream: classData.context.stream || classStream
        }, slot || firstEmptySlot() || {}),
        ...preset
      }
    });
  };

  const openEdit = (entry) => {
    if (!classData) return;
    setLessonKey((key) => key + 1);
    setLessonError('');
    setFieldErrors({});
    setLessonDialog({
      mode: 'edit',
      entry,
      initialForm: formFromEntry(entry, classData.context)
    });
  };

  const handlePublishedConflict = (err, retry) => {
    const data = err?.response?.data;
    if (data?.code !== 'published_timetable') return false;
    setConfirmState({
      title: 'Create a working revision?',
      message: 'This timetable is published. Your change will be saved as an unpublished revision, so students and teachers keep the current version until you publish again.',
      confirmLabel: 'Save revision',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState(null);
        await retry();
      }
    });
    return true;
  };

  const saveLesson = async (form, { confirmPublishedChange = false } = {}) => {
    if (!classData) return;
    setLessonSaving(true);
    setLessonError('');
    setFieldErrors({});
    try {
      const body = { ...form, confirmPublishedChange };
      if (form.id) await api.put(`/admin/timetable/entries/${form.id}`, body);
      else await api.post('/admin/timetable/entries', body);
      setLessonDialog(null);
      setNotice({ tone: 'success', message: form.id ? 'Lesson updated.' : 'Lesson scheduled.' });
      await refreshClass();
    } catch (err) {
      if (handlePublishedConflict(err, () => saveLesson(form, { confirmPublishedChange: true }))) return;
      const data = err?.response?.data;
      setLessonError(data?.error || apiError(err));
      if (data?.field) setFieldErrors({ [data.field]: data.error });
    } finally {
      setLessonSaving(false);
    }
  };

  const performDelete = async (entry, confirmPublishedChange = false) => {
    setActionError('');
    try {
      await api.delete(`/admin/timetable/entries/${entry._id}`, {
        params: { confirmPublishedChange }
      });
      setLessonDialog(null);
      setConfirmState(null);
      setNotice({ tone: 'success', message: 'Lesson deleted.' });
      await refreshClass();
    } catch (err) {
      if (handlePublishedConflict(err, () => performDelete(entry, true))) return;
      setActionError(apiError(err));
    }
  };

  const requestDelete = (entry) => {
    setConfirmState({
      title: 'Delete this lesson?',
      message: `${entry.subjectName || 'This lesson'} on ${dayName(entry.day)} period ${entry.period} will be removed from the working timetable.`,
      confirmLabel: 'Delete lesson',
      tone: 'danger',
      onConfirm: () => performDelete(entry)
    });
  };

  const duplicateLesson = (form) => {
    setLessonDialog(null);
    openCreate({ day: form.day, period: form.period }, {
      subjectId: form.subjectId,
      subjectName: form.subjectName,
      teacherId: form.teacherId,
      teacherName: form.teacherName,
      roomId: form.roomId,
      room: form.room,
      notes: form.notes
    });
  };

  const openSetup = async () => {
    setSetupError('');
    if (classData?.config && classData.context.academicYearId === selection.yearId) {
      setSetupState({ config: classData.config, context: classData.context });
      return;
    }
    try {
      const response = await api.get('/admin/timetable/config', {
        params: { academicYearId: selection.yearId || undefined }
      });
      setSetupState({
        config: response.data.config,
        context: {
          ...response.data.context,
          academicYearName: selectedYear?.name || response.data.context.academicYearName
        }
      });
    } catch (err) {
      setActionError(apiError(err));
    }
  };

  const saveSetup = async (body, confirm = false) => {
    setSetupSaving(true);
    setSetupError('');
    try {
      const response = await api.put('/admin/timetable/config', { ...body, confirm });
      setSetupState(null);
      setConfirmState(null);
      setNotice({ tone: 'success', message: 'Timetable setup saved.' });
      if (response.data.warnings?.length) {
        setNotice({ tone: 'warning', message: response.data.warnings[0] });
      }
      await fetchOptions(selection.yearId || undefined);
      await refreshClass();
    } catch (err) {
      const data = err?.response?.data;
      if (data?.code === 'config_affects_entries' && !confirm) {
        const examples = (data.examples || []).slice(0, 3)
          .map((row) => `${row.classLabel} ${dayName(row.day)} P${row.period}`)
          .join(', ');
        setConfirmState({
          title: 'Apply this setup change?',
          message: `${data.affectedEntries} existing lesson${data.affectedEntries === 1 ? '' : 's'} use periods that will no longer exist. They will be preserved and flagged as issues.${examples ? ` Examples: ${examples}.` : ''}`,
          confirmLabel: 'Apply and preserve lessons',
          tone: 'primary',
          onConfirm: () => saveSetup(body, true)
        });
      } else {
        setSetupError(data?.error || apiError(err));
      }
    } finally {
      setSetupSaving(false);
    }
  };

  const handleCopyPreview = async (body) => {
    setCopyPreviewing(true);
    setCopyError('');
    try {
      const response = await api.post('/admin/timetable/copy/preview', body);
      setCopyPreview(response.data);
    } catch (err) {
      setCopyPreview(null);
      setCopyError(apiError(err));
    } finally {
      setCopyPreviewing(false);
    }
  };

  const handleCopy = async (body) => {
    setCopySaving(true);
    setCopyError('');
    try {
      const response = await api.post('/admin/timetable/copy', body);
      setCopyOpen(false);
      setCopyPreview(null);
      setNotice({
        tone: 'success',
        message: `Copied ${response.data.copied} lesson${response.data.copied === 1 ? '' : 's'}${response.data.skipped?.length ? `; ${response.data.skipped.length} occupied slot${response.data.skipped.length === 1 ? '' : 's'} kept` : ''}.`
      });
      const nextSelection = {
        yearId: body.destinationAcademicYearId || selection.yearId,
        grade: body.destinationGradeLevel,
        section: body.destinationSection,
        stream: body.destinationStream || ''
      };
      setSelection(nextSelection);
      changeView('week');
      await fetchClass({
        academicYearId: nextSelection.yearId,
        gradeLevel: nextSelection.grade,
        section: nextSelection.section,
        stream: nextSelection.stream
      });
      syncUrl({
        year: nextSelection.yearId,
        grade: nextSelection.grade,
        section: nextSelection.section,
        stream: nextSelection.stream,
        view: 'week'
      });
    } catch (err) {
      const data = err?.response?.data;
      if (data?.code === 'published_timetable') {
        setConfirmState({
          title: 'Create a working revision?',
          message: 'The destination timetable is published. Copying will create an unpublished revision.',
          confirmLabel: 'Copy as revision',
          tone: 'primary',
          onConfirm: async () => {
            setConfirmState(null);
            await handleCopy({ ...body, confirmPublishedChange: true });
          }
        });
      } else if (data?.code === 'copy_confirmation_required') {
        setCopyError('Confirm that the destination already has lessons before copying.');
      } else {
        setCopyError(data?.error || apiError(err));
      }
    } finally {
      setCopySaving(false);
    }
  };

  const saveBulk = async (body, confirmPublishedChange = false) => {
    setBulkSaving(true);
    setBulkError('');
    try {
      const response = await api.post('/admin/timetable/entries/bulk', { ...body, confirmPublishedChange });
      setBulkOpen(false);
      setNotice({
        tone: 'success',
        message: `${response.data.entries?.length || 0} lesson${response.data.entries?.length === 1 ? '' : 's'} scheduled.`
      });
      await refreshClass();
    } catch (err) {
      if (handlePublishedConflict(err, () => saveBulk(body, true))) return;
      setBulkError(err?.response?.data?.error || apiError(err));
    } finally {
      setBulkSaving(false);
    }
  };

  const publish = async () => {
    if (!classData) return;
    setPublishing(true);
    setActionError('');
    try {
      await api.post('/admin/timetable/publish', {
        academicYearId: classData.context.academicYearId,
        gradeLevel: classData.context.gradeLevel,
        section: classData.context.section,
        stream: classData.context.stream
      });
      setNotice({ tone: 'success', message: 'Timetable published. Students and teachers can now see this version.' });
      await refreshClass();
    } catch (err) {
      const data = err?.response?.data;
      if (data?.code === 'timetable_conflicts') {
        setView('issues');
        syncUrl({ view: 'issues' });
        setActionError('Resolve the critical schedule issues before publishing.');
      } else {
        setActionError(data?.error || apiError(err));
      }
    } finally {
      setPublishing(false);
    }
  };

  const requestWithdraw = () => {
    if (!classData) return;
    setConfirmState({
      title: 'Withdraw this publication?',
      message: 'Students and teachers will stop seeing this timetable as published. The lessons are preserved as a draft.',
      confirmLabel: 'Withdraw publication',
      tone: 'danger',
      onConfirm: async () => {
        try {
          await api.post('/admin/timetable/unpublish', {
            academicYearId: classData.context.academicYearId,
            gradeLevel: classData.context.gradeLevel,
            section: classData.context.section,
            stream: classData.context.stream,
            confirm: true
          });
          setConfirmState(null);
          setNotice({ tone: 'success', message: 'Publication withdrawn.' });
          await refreshClass();
        } catch (err) {
          setActionError(apiError(err));
        }
      }
    });
  };

  const exportCsv = async () => {
    if (!classData) return;
    setActionError('');
    try {
      const response = await api.get('/admin/timetable/export', {
        params: {
          academicYearId: classData.context.academicYearId,
          gradeLevel: classData.context.gradeLevel,
          section: classData.context.section,
          stream: classData.context.stream
        },
        responseType: 'blob'
      });
      const section = classData.context.section ? `-${classData.context.section}` : '';
      downloadBlob(response.data, `timetable-grade-${classData.context.gradeLevel}${section}.csv`);
      setNotice({ tone: 'success', message: 'Timetable CSV downloaded.' });
    } catch (err) {
      setActionError(apiError(err));
    }
  };

  const openIssue = (issue) => {
    if (issue.entryId) {
      const entry = classData?.entries.find((row) => row._id === issue.entryId);
      if (entry) {
        openEdit(entry);
        return;
      }
      setActionError('That lesson belongs to another class. Choose that class above to open it.');
      return;
    }
    if (issue.type === 'empty_periods') {
      openCreate();
      return;
    }
    if (issue.type === 'unscheduled_subject') {
      const subject = options?.subjects?.find((row) => row.name === issue.subjectName);
      openCreate(null, subject ? { subjectId: subject._id, subjectName: subject.name } : {});
    }
  };

  const clearFilters = () => setFilters({ q: '', subjectId: '', teacherId: '', roomId: '', conflictOnly: false });

  const secondaryActions = [
    { label: 'Timetable setup', icon: 'settings', onClick: openSetup, disabled: !canManagePeriods },
    { label: 'Copy timetable', icon: 'copy', onClick: () => { setCopyPreview(null); setCopyError(''); setCopyOpen(true); }, disabled: !classData || !canEdit },
    { divider: true },
    { label: 'Export CSV', icon: 'download', onClick: exportCsv, disabled: !classData || !canExport },
    { label: 'Print timetable', icon: 'printer', onClick: () => window.print(), disabled: !classData },
    ...(context?.status === 'published' ? [{ divider: true }, { label: 'Withdraw publication', icon: 'x', danger: true, onClick: requestWithdraw, disabled: !canEdit }] : [])
  ];

  if (optionsState.loading && !options) {
    return (
      <div className="tt-page tt-initial">
        <div className="tt-initial-mark"><Icon name="clock" size={28} /></div>
        <h1>Preparing the timetable workspace</h1>
        <p>Loading school days, classes and staff assignments.</p>
        <Spinner label="Loading timetable setup…" />
      </div>
    );
  }

  if (optionsState.error && !options) {
    return (
      <div className="tt-page">
        <ErrorState
          title="The timetable workspace could not load"
          message={optionsState.error}
          onRetry={() => fetchOptions(selection.yearId || undefined)}
        />
      </div>
    );
  }

  const statCards = classData ? [
    {
      icon: 'grid',
      label: 'Scheduled periods',
      value: `${classData.stats.scheduledPeriods}/${classData.stats.totalPeriods}`,
      hint: `${classData.stats.completionPercent}% of the week`,
      tone: 'blue'
    },
    {
      icon: 'clock',
      label: 'Teaching hours',
      value: `${classData.stats.teachingHours}h`,
      hint: 'Based on configured period lengths',
      tone: 'violet'
    },
    {
      icon: 'calendar',
      label: 'Unassigned periods',
      value: classData.stats.emptyPeriods,
      hint: 'Empty teaching slots',
      tone: 'amber'
    },
    {
      icon: 'user',
      label: 'Teacher conflicts',
      value: classData.stats.teacherConflicts,
      hint: classData.stats.teacherConflicts ? 'Click to review issues' : 'No double bookings',
      tone: classData.stats.teacherConflicts ? 'red' : 'green',
      onClick: classData.stats.teacherConflicts ? () => changeView('issues') : undefined
    },
    {
      icon: 'building',
      label: 'Room conflicts',
      value: classData.stats.roomConflicts,
      hint: classData.stats.roomConflicts ? 'Click to review issues' : 'No room clashes',
      tone: classData.stats.roomConflicts ? 'red' : 'green',
      onClick: classData.stats.roomConflicts ? () => changeView('issues') : undefined
    },
    {
      icon: 'checkCircle',
      label: 'Completion',
      value: `${classData.stats.completionPercent}%`,
      hint: `${classData.stats.issueCounts.error} critical · ${classData.stats.issueCounts.warning} warnings`,
      tone: classData.stats.issueCounts.error ? 'red' : 'green'
    }
  ] : [];

  return (
    <div className="tt-page">
      <div className="tt-print-head">
        <div className="tt-print-brand">
          {options?.school?.logo && <img src={assetUrl(options.school.logo)} alt="" />}
          <div>
            <strong>{options?.school?.name || 'School timetable'}</strong>
            <span>{context?.academicYearName || selectedYear?.name || 'Academic year not set'}</span>
          </div>
        </div>
        <div className="tt-print-class">
          <strong>{context?.classLabel || 'Class timetable'}</strong>
          <span>{status.label}{context?.version ? ` · Version ${context.version}` : ''}</span>
        </div>
      </div>

      <header className="tt-hero tt-no-print">
        <div className="tt-hero-copy">
          <span className="tt-hero-icon" aria-hidden="true"><Icon name="clock" size={26} /></span>
          <div className="tt-hero-text">
            <span className="tt-eyebrow">Academic operations</span>
            <h1>Class timetable</h1>
            <p>
              Build the real school week, protect teachers and rooms from double bookings,
              and publish a version students and staff can rely on.
            </p>
            <div className="tt-hero-meta">
              <span><Icon name="building" size={13} />{options?.school?.name || 'Your school'}</span>
              <span><Icon name="calendar" size={13} />{selectedYear?.name || context?.academicYearName || 'No academic year'}</span>
              <span><Icon name="layers" size={13} />{config?.days?.length || 0} school days · {teachingPeriods.length} teaching periods</span>
            </div>
            <div className="tt-hero-actions">
              {context && canEdit && (
                <button type="button" className="btn btn-primary" onClick={() => openCreate()}>
                  <Icon name="plus" size={15} /> Schedule lesson
                </button>
              )}
              {context && canEdit && (
                <button
                  type="button"
                  className={`btn ${context.status === 'published' ? 'btn-outline' : 'btn-success'}`}
                  onClick={publish}
                  disabled={publishing || !classData?.entries?.length || context.status === 'published'}
                >
                  <Icon name="checkCircle" size={15} />
                  {publishing ? 'Publishing…' : context.status === 'changes_pending' ? 'Publish changes' : context.status === 'published' ? 'Published' : 'Publish timetable'}
                </button>
              )}
              {context && (
                <button type="button" className="btn btn-outline" onClick={() => { setBulkError(''); setBulkOpen(true); }} disabled={!canEdit}>
                  <Icon name="layers" size={15} /> Bulk schedule
                </button>
              )}
              <RowMenu items={secondaryActions} title="More timetable actions" label="More" />
            </div>
          </div>
        </div>
        <aside className="tt-hero-side">
          <label className="tt-year-picker">
            <span>Academic year</span>
            <select
              value={selection.yearId}
              onChange={(event) => handleYearChange(event.target.value)}
              aria-label="Academic year"
            >
              {!years.length && <option value="">No academic year configured</option>}
              {years.map((year) => (
                <option key={year._id} value={year._id}>{year.name}{year.isCurrent ? ' · current' : ''}</option>
              ))}
            </select>
          </label>
          <div className={`tt-status-card is-${status.tone}`}>
            <span className="tt-status-card-top">
              <span className="tt-status-pill">{status.label}</span>
              {context?.version > 0 && <small>v{context.version}</small>}
            </span>
            <strong>{context ? context.classLabel : 'No class loaded'}</strong>
            <span>{status.hint}</span>
            {context?.publishedAt && (
              <small>Published {formatDate(context.publishedAt)}{context.publishedByName ? ` by ${context.publishedByName}` : ''}</small>
            )}
          </div>
        </aside>
      </header>

      <section className="tt-picker-card tt-no-print">
        <div className="tt-picker-copy">
          <span className="tt-picker-icon"><Icon name="users" size={20} /></span>
          <div>
            <h2>Choose a class to manage</h2>
            <p>Pick the academic year, grade and section. The timetable loads only that class’s authoritative schedule.</p>
          </div>
        </div>
        {classes.length === 0 ? (
          <div className="tt-picker-empty">
            <strong>No classes found</strong>
            <span>Add students or class records first, then return here to build the timetable.</span>
            <Link className="btn btn-outline btn-sm" to="/admin/students">Open students</Link>
          </div>
        ) : (
          <div className="tt-picker-fields">
            <label className="field">
              <span>Grade</span>
              <select value={selection.grade} onChange={(event) => handleGradeChange(event.target.value)}>
                <option value="">Choose a grade…</option>
                {gradeOptions.map((grade) => <option key={grade} value={grade}>Grade {grade}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Section</span>
              <select value={selection.section} onChange={(event) => handleSectionChange(event.target.value)}>
                <option value="">Choose a section…</option>
                {sectionOptions.map((section) => (
                  <option key={section || 'none'} value={section}>{section || 'No section'}</option>
                ))}
              </select>
            </label>
            <div className="field tt-stream-field">
              <span>Stream / group</span>
              <strong>{classStream || 'General'}</strong>
              <small>{selectedClassRow ? `${selectedClassRow.studentCount || 0} active students` : 'From the class record'}</small>
            </div>
            <button type="button" className="btn btn-primary tt-load-btn" onClick={loadClass} disabled={classState.loading}>
              {classState.loading ? 'Loading…' : 'Load timetable'}
            </button>
          </div>
        )}
      </section>

      {actionError && (
        <div className="tt-page-alert tt-no-print" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{actionError}</span>
          <button type="button" className="tt-alert-close" onClick={() => setActionError('')} aria-label="Dismiss error"><Icon name="x" size={14} /></button>
        </div>
      )}

      {notice && (
        <div className={`tt-toast is-${notice.tone || 'success'} tt-no-print`} role="status">
          <Icon name={notice.tone === 'warning' ? 'alertTriangle' : 'checkCircle'} size={16} />
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notification"><Icon name="x" size={13} /></button>
        </div>
      )}

      {classState.loading && (
        <div className="tt-board tt-loading-board">
          <Spinner label="Loading the class timetable…" />
        </div>
      )}

      {classState.error && !classState.loading && !classData && (
        <ErrorState
          title="This class timetable could not load"
          message={classState.error}
          onRetry={loadClass}
        />
      )}

      {!classState.loading && !classState.error && !classData && (
        <section className="tt-intro-grid tt-no-print">
          <article className="tt-intro-card">
            <span className="tt-intro-number">01</span>
            <Icon name="calendar" size={20} />
            <h3>Set the real school week</h3>
            <p>School days, lesson periods, breaks and lunch are configured once, then every class uses them.</p>
          </article>
          <article className="tt-intro-card">
            <span className="tt-intro-number">02</span>
            <Icon name="users" size={20} />
            <h3>Schedule with confidence</h3>
            <p>Teacher, room and class conflicts are checked before a lesson is saved, not after publication.</p>
          </article>
          <article className="tt-intro-card">
            <span className="tt-intro-number">03</span>
            <Icon name="checkCircle" size={20} />
            <h3>Publish a trusted version</h3>
            <p>Draft freely, review the issues panel, then publish. Later edits become a clearly marked revision.</p>
          </article>
        </section>
      )}

      {classData && (
        <>
          <section className="tt-class-card">
            <div className="tt-class-copy">
              <span className="tt-eyebrow">Selected class</span>
              <h2>{classData.context.classLabel}</h2>
              <p>
                {classData.config.name} · {classData.config.days.length} school days · {teachingPeriods.length} teaching periods
                {classData.context.academicYearName ? ` · ${classData.context.academicYearName}` : ''}
              </p>
            </div>
            <div className="tt-class-side">
              <span className={`tt-status-pill is-${status.tone}`}>{status.label}</span>
              {classData.context.version > 0 && <span className="tt-version-pill">Version {classData.context.version}</span>}
              {classData.context.publishedAt && (
                <small className="tt-published-meta">Published {formatDateTime(classData.context.publishedAt)}</small>
              )}
              {classData.duplicates > 0 && (
                <span className="tt-duplicate-warning"><Icon name="alertTriangle" size={13} />{classData.duplicates} legacy duplicate row{classData.duplicates === 1 ? '' : 's'}</span>
              )}
            </div>
          </section>

          {classData.entries.length > 0 ? (
            <div className="tt-stats tt-no-print">
              {statCards.map((card) => <SummaryCard key={card.label} {...card} />)}
            </div>
          ) : (
            <div className="tt-empty-board tt-no-print">
              <span className="tt-empty-board-icon"><Icon name="calendar" size={24} /></span>
              <div>
                <strong>No lessons in this timetable yet</strong>
                <p>Start with a subject and teacher, or configure the school week first if the periods look wrong.</p>
              </div>
              <div className="tt-empty-board-actions">
                {canEdit && <button type="button" className="btn btn-primary btn-sm" onClick={() => openCreate()}><Icon name="plus" size={14} /> Create first lesson</button>}
                {canManagePeriods && <button type="button" className="btn btn-outline btn-sm" onClick={openSetup}><Icon name="settings" size={14} /> Timetable setup</button>}
              </div>
            </div>
          )}

          <div className="tt-view-bar tt-no-print">
            <div className="tt-view-tabs" role="tablist" aria-label="Timetable views">
              {VIEW_OPTIONS.map((item) => (
                <button
                  type="button"
                  key={item.key}
                  role="tab"
                  aria-selected={view === item.key}
                  className={view === item.key ? 'is-active' : ''}
                  onClick={() => changeView(item.key)}
                >
                  <Icon name={item.icon} size={15} />
                  <span>{item.label}</span>
                  {item.key === 'issues' && issueCount > 0 && <span className="tt-tab-badge">{issueCount}</span>}
                </button>
              ))}
            </div>
            <div className="tt-view-meta">
              <span>{classData.entries.length} scheduled lessons</span>
              <span className={classData.issueCounts.error ? 'is-danger' : ''}>
                {classData.issueCounts.error} critical · {classData.issueCounts.warning} warnings
              </span>
            </div>
          </div>

          {(view === 'week' || view === 'day' || view === 'compact') && (
            <section className="tt-board">
              <div className="tt-board-head">
                <div>
                  <span className="tt-eyebrow">
                    {view === 'week' ? 'Weekly grid' : view === 'day' ? 'Daily view' : 'Compact week'}
                  </span>
                  <h3>{classData.context.classLabel}</h3>
                  <p>
                    {view === 'day'
                      ? 'A focused list of every period on one school day.'
                      : 'Click a lesson to edit it, or an empty period to schedule one.'}
                  </p>
                </div>
                <div className="tt-legend" aria-label="Schedule legend">
                  <span><i className="tt-legend-dot is-error" />Critical</span>
                  <span><i className="tt-legend-dot is-warning" />Warning</span>
                  <span><i className="tt-legend-dot is-info" />Note</span>
                </div>
              </div>

              <div className="tt-toolbar tt-no-print">
                <label className="tt-search">
                  <Icon name="search" size={15} />
                  <input
                    value={filters.q}
                    onChange={(event) => setFilters((current) => ({ ...current, q: event.target.value }))}
                    placeholder="Search subject, teacher, room or note…"
                    aria-label="Search timetable"
                  />
                </label>
                <select
                  value={filters.subjectId}
                  onChange={(event) => setFilters((current) => ({ ...current, subjectId: event.target.value }))}
                  aria-label="Filter by subject"
                >
                  <option value="">All subjects</option>
                  {subjectFilters.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
                <select
                  value={filters.teacherId}
                  onChange={(event) => setFilters((current) => ({ ...current, teacherId: event.target.value }))}
                  aria-label="Filter by teacher"
                >
                  <option value="">All teachers</option>
                  {teacherFilters.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
                <select
                  value={filters.roomId}
                  onChange={(event) => setFilters((current) => ({ ...current, roomId: event.target.value }))}
                  aria-label="Filter by room"
                >
                  <option value="">All rooms</option>
                  {roomFilters.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
                <label className="tt-filter-toggle">
                  <input
                    type="checkbox"
                    checked={filters.conflictOnly}
                    onChange={(event) => setFilters((current) => ({ ...current, conflictOnly: event.target.checked }))}
                  />
                  <span>Issues only</span>
                </label>
                {activeFilterCount > 0 && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                    Clear {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'}
                  </button>
                )}
              </div>

              {activeFilterCount > 0 && (
                <div className="tt-filter-summary tt-no-print">
                  Showing {filteredEntries.length} of {classData.entries.length} lessons.
                  {filteredEntries.length === 0 && ' No lesson matches these filters.'}
                </div>
              )}

              {activeFilterCount > 0 && filteredEntries.length === 0 ? (
                <div className="tt-no-results">
                  <Icon name="search" size={24} />
                  <strong>No lessons match these filters</strong>
                  <button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>Clear filters</button>
                </div>
              ) : (
                <ScheduleGrid
                  config={config}
                  entries={filteredEntries}
                  mode={view}
                  selectedDay={activeDay}
                  onDayChange={(nextDay) => { setDay(nextDay); syncUrl({ day: nextDay }); }}
                  onCellClick={canEdit ? (dayNumber, period) => openCreate({ day: dayNumber, period }) : undefined}
                  onEntryClick={canEdit ? openEdit : undefined}
                  issuesByEntryId={issuesByEntryId}
                  readOnly={!canEdit}
                />
              )}
            </section>
          )}

          {view === 'teacher' && (
            <section className="tt-board">
              <div className="tt-board-head">
                <div>
                  <span className="tt-eyebrow">Teacher view</span>
                  <h3>{teacherView.data?.teacher?.name || 'Choose a teacher'}</h3>
                  <p>Inspect a teacher’s week across every class without changing the schedule.</p>
                </div>
                <label className="field tt-view-select">
                  <span>Teacher</span>
                  <select
                    value={teacherView.id}
                    onChange={(event) => chooseTeacher(event.target.value)}
                  >
                    <option value="">Choose a teacher…</option>
                    {(options?.teachers || []).map((teacher) => <option key={teacher._id} value={teacher._id}>{teacher.name}</option>)}
                  </select>
                </label>
              </div>
              {teacherView.loading && <Spinner label="Loading teacher schedule…" />}
              {teacherView.error && <ErrorState message={teacherView.error} onRetry={() => loadTeacher(teacherView.id)} />}
              {!teacherView.loading && !teacherView.error && teacherView.data && (
                <>
                  <StatStrip items={[
                    { label: 'Scheduled periods', value: teacherView.data.summary.scheduledPeriods },
                    { label: 'Teaching hours', value: `${teacherView.data.summary.teachingHours}h` },
                    { label: 'Classes', value: teacherView.data.summary.classes },
                    { label: 'Conflicts', value: teacherView.data.summary.conflicts }
                  ]} />
                  <ScheduleGrid
                    config={teacherView.data.config}
                    entries={teacherView.data.entries}
                    mode="teacher"
                    issuesByEntryId={teacherIssuesByEntryId}
                    readOnly
                  />
                </>
              )}
              {!teacherView.loading && !teacherView.error && !teacherView.data && (
                <EmptyState icon="user" title="Choose a teacher" hint="Select a teacher above to inspect their timetable." />
              )}
            </section>
          )}

          {view === 'room' && (
            <section className="tt-board">
              <div className="tt-board-head">
                <div>
                  <span className="tt-eyebrow">Room view</span>
                  <h3>{roomView.data?.room?.name || 'Choose a room'}</h3>
                  <p>See how a classroom is used across classes and catch room clashes early.</p>
                </div>
                <label className="field tt-view-select">
                  <span>Room</span>
                  <select
                    value={roomView.id}
                    onChange={(event) => chooseRoom(event.target.value)}
                  >
                    <option value="">Choose a room…</option>
                    {(options?.rooms || []).map((room) => <option key={room._id} value={room._id}>{room.name}{room.code ? ` (${room.code})` : ''}</option>)}
                  </select>
                </label>
              </div>
              {roomView.loading && <Spinner label="Loading room schedule…" />}
              {roomView.error && <ErrorState message={roomView.error} onRetry={() => loadRoom(roomView.id)} />}
              {!roomView.loading && !roomView.error && roomView.data && (
                <>
                  <StatStrip items={[
                    { label: 'Scheduled periods', value: roomView.data.summary.scheduledPeriods },
                    { label: 'Classes', value: roomView.data.summary.classes },
                    { label: 'Conflicts', value: roomView.data.summary.conflicts },
                    { label: 'Capacity', value: roomView.data.room.capacity || '—' }
                  ]} />
                  <ScheduleGrid
                    config={roomView.data.config}
                    entries={roomView.data.entries}
                    mode="room"
                    issuesByEntryId={roomIssuesByEntryId}
                    readOnly
                  />
                </>
              )}
              {!roomView.loading && !roomView.error && !roomView.data && (
                <EmptyState icon="building" title="Choose a room" hint="Select a room above to inspect its weekly bookings." />
              )}
            </section>
          )}

          {view === 'issues' && (
            <section className="tt-board">
              <IssuesPanel issues={classData.issues} onOpenIssue={openIssue} onOpenGrid={() => openCreate()} />
            </section>
          )}
        </>
      )}

      {lessonDialog && classData && (
        <LessonDialog
          key={lessonKey}
          open
          mode={lessonDialog.mode}
          entry={lessonDialog.entry}
          context={classData.context}
          config={config}
          subjects={options?.subjects || []}
          teachers={options?.teachers || []}
          assignments={options?.teacherAssignments || []}
          rooms={options?.rooms || []}
          initialForm={lessonDialog.initialForm}
          saving={lessonSaving}
          error={lessonError}
          fieldErrors={fieldErrors}
          onClose={() => { setLessonDialog(null); setLessonError(''); }}
          onSave={saveLesson}
          onDelete={requestDelete}
          onDuplicate={duplicateLesson}
        />
      )}

      {setupState && (
        <TimetableSetupDialog
          key={`setup-${setupState.context?.academicYearId || 'none'}-${setupState.config?.updatedAt || ''}`}
          open
          config={setupState.config}
          context={setupState.context}
          saving={setupSaving}
          error={setupError}
          onClose={() => { setSetupState(null); setSetupError(''); }}
          onSave={saveSetup}
        />
      )}

      {copyOpen && classData && (
        <CopyTimetableDialog
          open
          options={options}
          current={classData.context}
          preview={copyPreview}
          previewing={copyPreviewing}
          saving={copySaving}
          error={copyError}
          onClose={() => { setCopyOpen(false); setCopyPreview(null); setCopyError(''); }}
          onPreview={handleCopyPreview}
          onCopy={handleCopy}
          onInvalidate={() => setCopyPreview(null)}
        />
      )}

      {bulkOpen && classData && (
        <BulkScheduleDialog
          open
          context={classData.context}
          config={config}
          subjects={options?.subjects || []}
          teachers={options?.teachers || []}
          rooms={options?.rooms || []}
          saving={bulkSaving}
          error={bulkError}
          onClose={() => { setBulkOpen(false); setBulkError(''); }}
          onSave={saveBulk}
        />
      )}

      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </div>
  );
}
