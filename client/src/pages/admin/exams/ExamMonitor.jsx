import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { WS_URL } from '../../../api';
import { useAuth } from '../../../context/AuthContext';
import { useRoleFlags } from '../../../utils/portal';
import Icon from '../../../components/Icon';
import EvidenceThumb from '../../../components/EvidenceThumb';
import { labelOf, severityOf, severityTone, sourceLabel } from '../../../utils/proctor';
import './examMonitor.css';

const QUICK_NOTES = [
  'Using a phone',
  'Looking at another screen',
  'Talking / disruptive',
  'Left the exam area',
  'Repeated warning ignored'
];

function initialsOf(name, fallback = '?') {
  const parts = String(name || fallback).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function fmtClock(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

function sortEvents(events) {
  return [...(events || [])].sort((a, b) => new Date(b.at) - new Date(a.at));
}

function eventSeverity(ev) {
  const given = Number(ev?.severity);
  return Number.isFinite(given) ? given : severityOf(ev?.type);
}

function riskOf(row) {
  const events = row.cheatEvents || [];
  const flags = Number(row.cheatFlags) || 0;
  const serious = events.filter((ev) => eventSeverity(ev) >= 3).length;
  const score = flags * 10 + events.reduce((sum, ev) => sum + eventSeverity(ev) * 2, 0);
  if (serious > 0 || flags >= 4) {
    return {
      tone: 'high',
      label: serious > 1 || flags >= 5 ? 'Critical' : 'High risk',
      score
    };
  }
  if (flags > 0) return { tone: 'watch', label: 'Watch', score };
  return { tone: 'clear', label: 'Clear', score };
}

function eventCategory(type) {
  if (type === 'camera_phone' || type === 'camera_covered' || type === 'camera_unavailable') return 'camera';
  if (type === 'admin_flag') return 'flag';
  if (['copy', 'cut', 'paste', 'shortcut', 'context_menu'].includes(type)) return 'input';
  if ([
    'tab_switch', 'window_blur', 'new_tab', 'tab_url_change', 'nav_attempt',
    'link_click', 'forced_exit', 'idle', 'fullscreen_exit', 'extension_missing'
  ].includes(type)) return 'focus';
  return 'other';
}

function EmptyState({ icon = 'inbox', title, hint, action }) {
  return (
    <div className="em-empty">
      <span className="em-empty__icon"><Icon name={icon} size={24} /></span>
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
      {action}
    </div>
  );
}

function EventRow({ ev, showStudent = true, onOpenStudent }) {
  const severity = eventSeverity(ev);
  const tone = severityTone(severity);
  return (
    <article className={`em-event em-event--sev${Math.min(3, Math.max(0, severity))}`}>
      <span
        className="em-event__marker"
        style={{ background: tone.color }}
        aria-hidden="true"
      />
      <div className="em-event__body">
        <div className="em-event__head">
          <span className="em-event__label">{ev.label || labelOf(ev.type)}</span>
          <span className="em-event__time">{fmtDateTime(ev.at)}</span>
        </div>
        {showStudent && (
          <div className="em-event__who">
            {onOpenStudent && ev.sessionId ? (
              <button type="button" className="em-linkbtn" onClick={() => onOpenStudent(ev.sessionId)}>
                {ev.name || ev.studentName || ev.studentId}
              </button>
            ) : (
              <span>{ev.name || ev.studentName || ev.studentId}</span>
            )}
            <span>
              {ev.studentId || ''}
              {ev.grade ? ` · Grade ${ev.grade}` : ''}
              {ev.section ? ` · Sec ${ev.section}` : ''}
            </span>
          </div>
        )}
        <div className="em-event__meta">
          <span>{sourceLabel(ev.source)}</span>
          {ev.detail ? <span>· {ev.detail}</span> : null}
          {ev.by ? <span>· by {ev.by}</span> : null}
          {ev.durationMs ? <span>· {(ev.durationMs / 1000).toFixed(1)}s</span> : null}
          {ev.total ? <span>· violation #{ev.total}</span> : null}
          {ev.url ? <span className="em-event__url">· {ev.url}</span> : null}
        </div>
      </div>
      {ev.evidenceUrl && (
        <div className="em-event__thumb">
          <EvidenceThumb
            url={ev.evidenceUrl}
            width={74}
            height={56}
            alt={ev.label || 'Camera evidence'}
          />
        </div>
      )}
    </article>
  );
}

function FlagDialog({ target, note, setNote, error, busy, onCancel, onSubmit }) {
  const inputRef = useRef(null);

  useEffect(() => {
    if (!target) return undefined;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
    };
  }, [target, busy, onCancel]);

  if (!target) return null;
  const name = target.studentName || target.studentId;
  return (
    <div
      className="em-dialog-layer"
      role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}
    >
      <div className="em-dialog" role="dialog" aria-modal="true" aria-label={`Flag ${name}`}>
        <div className="em-dialog__head">
          <span className="em-dialog__icon"><Icon name="shield" size={18} /></span>
          <div>
            <h3>Flag {name}</h3>
            <p>{target.studentId}{target.grade ? ` · Grade ${target.grade}` : ''}{target.section ? ` · Sec ${target.section}` : ''}</p>
          </div>
          <button type="button" className="em-iconbtn" onClick={onCancel} disabled={busy} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="em-dialog__body">
          <label className="em-field">
            <span>What did you see?</span>
            <textarea
              ref={inputRef}
              rows={3}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a short, factual note for the discipline record…"
            />
          </label>
          <div className="em-quicknotes">
            {QUICK_NOTES.map((text) => (
              <button
                key={text}
                type="button"
                className={`em-quicknote${note === text ? ' is-active' : ''}`}
                onClick={() => setNote(text)}
              >
                {text}
              </button>
            ))}
          </div>
          {error && <div className="em-inline-error" role="alert">{error}</div>}
          <p className="em-dialog__hint">
            This adds one violation flag and an invigilator event to the student&apos;s exam record.
            It never submits or grades the paper.
          </p>
        </div>
        <div className="em-dialog__foot">
          <button type="button" className="em-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="em-btn em-btn--danger" onClick={onSubmit} disabled={busy}>
            <Icon name="shield" size={14} /> {busy ? 'Flagging…' : 'Add flag'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ExamMonitor({
  examId = '',
  exams = [],
  examsLoading = false,
  onExamChange,
  autoRefreshMs = 4000
}) {
  const { session: authSession } = useAuth();
  const { base, isTeacher, isRegistrar } = useRoleFlags();
  const canOpenStudentFile = !isTeacher && !isRegistrar && base !== '/teacher' && base !== '/registrar';
  const canOpenReport = base !== '/teacher' && base !== '/registrar';

  const [exam, setExam] = useState(null);
  const [board, setBoard] = useState([]);
  const [counts, setCounts] = useState({ total: 0, inProgress: 0, submitted: 0, withViolations: 0, evidenceCount: 0 });
  const [loading, setLoading] = useState(!!examId);
  const [error, setError] = useState('');
  const [lastSync, setLastSync] = useState(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [online, setOnline] = useState(false);
  const [view, setView] = useState('board');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('risk');
  const [timeline, setTimeline] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineLoaded, setTimelineLoaded] = useState(false);
  const [tQuery, setTQuery] = useState('');
  const [tCategory, setTCategory] = useState('all');
  const [eQuery, setEQuery] = useState('');
  const [drawerSessionId, setDrawerSessionId] = useState('');
  const [flagTarget, setFlagTarget] = useState(null);
  const [flagNote, setFlagNote] = useState('');
  const [flagError, setFlagError] = useState('');
  const [flagBusy, setFlagBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState(null);

  const toastTimer = useRef(null);
  const timelineLoadedRef = useRef(false);
  const timelineLoadingRef = useRef(false);

  const showToast = useCallback((msg, kind = 'ok') => {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 5500);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const fetchLive = useCallback(async () => {
    if (!examId) return;
    try {
      const res = await api.get(`/admin/exams/${examId}/live`, { silent: true });
      setExam(res.data.exam || null);
      setBoard(Array.isArray(res.data.board) ? res.data.board : []);
      const c = res.data.counts || {};
      setCounts({
        total: c.total ?? 0,
        inProgress: c.inProgress ?? 0,
        submitted: c.submitted ?? 0,
        withViolations: c.withViolations ?? 0,
        evidenceCount: c.evidenceCount ?? 0
      });
      setLastSync(Date.now());
      setError('');
    } catch (e) {
      const status = e.response?.status;
      if (status === 404) setError('This exam could not be found, or it was removed.');
      else if (status === 403) setError('You do not have permission to monitor this exam.');
      else setError('Live data could not be refreshed. Showing the last available snapshot.');
    } finally {
      setLoading(false);
    }
  }, [examId]);

  const fetchTimeline = useCallback(async () => {
    if (!examId) return;
    timelineLoadingRef.current = true;
    setTimelineLoading(true);
    try {
      const res = await api.get(`/admin/exams/${examId}/proctor-report`);
      const events = (res.data.sessions || []).flatMap((s) => (
        (s.events || []).map((ev) => ({
          ...ev,
          name: s.name,
          studentName: s.name,
          studentId: s.studentId,
          grade: s.grade,
          section: s.section,
          sessionId: s.sessionId
        }))
      ));
      events.sort((a, b) => new Date(b.at) - new Date(a.at));
      setTimeline(events);
      timelineLoadedRef.current = true;
      setTimelineLoaded(true);
    } catch {
      setTimeline([]);
    } finally {
      timelineLoadingRef.current = false;
      setTimelineLoading(false);
    }
  }, [examId]);

  // Reset when switching exams.
  useEffect(() => {
    timelineLoadedRef.current = false;
    timelineLoadingRef.current = false;
    setExam(null);
    setBoard([]);
    setCounts({ total: 0, inProgress: 0, submitted: 0, withViolations: 0, evidenceCount: 0 });
    setError('');
    setTimeline([]);
    setTimelineLoaded(false);
    setTimelineLoading(false);
    setDrawerSessionId('');
    setFlagTarget(null);
    setView('board');
    setQuery('');
    setFilter('all');
    setTQuery('');
    setTCategory('all');
    setEQuery('');
    setLastSync(null);
    if (!examId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    fetchLive();
  }, [examId, fetchLive]);

  // Poll while the tab is visible; the WebSocket covers instant updates and
  // polling closes any gap if the socket drops.
  useEffect(() => {
    if (!examId) return undefined;
    const iv = window.setInterval(() => {
      if (!document.hidden) fetchLive();
    }, Math.max(1500, Number(autoRefreshMs) || 4000));
    return () => window.clearInterval(iv);
  }, [examId, fetchLive, autoRefreshMs]);

  useEffect(() => {
    const iv = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);

  // Realtime updates, with auto-reconnect.
  useEffect(() => {
    if (!examId) {
      setOnline(false);
      return undefined;
    }
    let stopped = false;
    let ws = null;
    let retry = null;

    const connect = () => {
      if (stopped) return;
      const token = localStorage.getItem('token') || authSession?.token || '';
      try {
        ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}&portal=admin`);
      } catch {
        retry = window.setTimeout(connect, 3500);
        return;
      }
      ws.onopen = () => { if (!stopped) setOnline(true); };
      ws.onclose = () => {
        if (stopped) return;
        setOnline(false);
        retry = window.setTimeout(connect, 3500);
      };
      ws.onerror = () => { if (!stopped) setOnline(false); };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (!msg || msg.examId !== examId) return;
        if (msg.type === 'cheat_alert') {
          const score = msg.score != null ? ` · ${msg.score}%` : '';
          const flag = msg.flags != null ? ` · violation #${msg.flags}` : '';
          showToast(`${msg.studentId || 'Student'} — ${labelOf(msg.event)}${flag}${score}`, 'alert');
          fetchLive();
          if (timelineLoadedRef.current) fetchTimeline();
        } else if (msg.type === 'exam_live_update') {
          fetchLive();
          if (timelineLoadedRef.current) fetchTimeline();
        }
      };
    };

    connect();
    return () => {
      stopped = true;
      if (retry) window.clearTimeout(retry);
      if (ws) { try { ws.close(); } catch { /* already closed */ } }
      setOnline(false);
    };
  }, [examId, authSession?.token, fetchLive, fetchTimeline, showToast]);

  const decorated = useMemo(() => board.map((row) => {
    const events = sortEvents(row.cheatEvents);
    const evidenceEvents = events.filter((ev) => ev.evidenceUrl);
    const flags = Number(row.cheatFlags) || 0;
    const total = Number(row.total) || 0;
    const answered = Number(row.answered) || 0;
    const minutes = Number(exam?.durationMinutes) || 0;
    const elapsedSeconds = row.status === 'in_progress'
      ? (Number(row.elapsedSeconds ?? row.activeElapsedSeconds) || 0)
        + (lastSync ? Math.max(0, Math.floor((nowTick - lastSync) / 1000)) : 0)
      : (Number(row.elapsedSeconds ?? row.activeElapsedSeconds) || 0);
    return {
      ...row,
      cheatFlags: flags,
      _events: events,
      _evidence: evidenceEvents,
      _latestEvidence: evidenceEvents[0] || null,
      _latestEvent: events[0] || null,
      _risk: riskOf(row),
      _elapsedSeconds: elapsedSeconds,
      _timeLeftSeconds: minutes > 0 ? minutes * 60 - elapsedSeconds : null,
      _progress: total > 0 ? Math.min(100, Math.round((answered / total) * 100)) : 0
    };
  }), [board, exam?.durationMinutes, lastSync, nowTick]);

  const evidenceCount = useMemo(
    () => decorated.reduce((n, row) => n + row._evidence.length, 0),
    [decorated]
  );
  const effectiveCounts = {
    total: counts.total || decorated.length,
    inProgress: counts.inProgress || decorated.filter((r) => r.status === 'in_progress').length,
    submitted: counts.submitted || decorated.filter((r) => r.status === 'submitted').length,
    withViolations: counts.withViolations || decorated.filter((r) => r.cheatFlags > 0).length,
    evidenceCount: counts.evidenceCount || evidenceCount
  };

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = decorated.filter((row) => {
      if (filter === 'live' && row.status !== 'in_progress') return false;
      if (filter === 'submitted' && row.status !== 'submitted') return false;
      if (filter === 'flagged' && row.cheatFlags <= 0) return false;
      if (filter === 'evidence' && row._evidence.length === 0) return false;
      if (!q) return true;
      const haystack = [
        row.studentName, row.studentId, row.grade, row.section
      ].filter((v) => v != null).join(' ').toLowerCase();
      return haystack.includes(q);
    });
    rows = [...rows];
    if (sort === 'name') {
      rows.sort((a, b) => String(a.studentName || a.studentId).localeCompare(String(b.studentName || b.studentId)));
    } else if (sort === 'progress') {
      rows.sort((a, b) => b._progress - a._progress);
    } else if (sort === 'score') {
      rows.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
    } else {
      rows.sort((a, b) => (
        b._risk.score - a._risk.score
        || b.cheatFlags - a.cheatFlags
        || String(a.studentName || a.studentId).localeCompare(String(b.studentName || b.studentId))
      ));
    }
    return rows;
  }, [decorated, query, filter, sort]);

  const timelineEvents = useMemo(() => {
    const q = tQuery.trim().toLowerCase();
    return timeline.filter((ev) => {
      if (tCategory === 'serious' && eventSeverity(ev) < 3) return false;
      if (tCategory !== 'all' && tCategory !== 'serious' && eventCategory(ev.type) !== tCategory) return false;
      if (!q) return true;
      const haystack = [
        ev.name, ev.studentName, ev.studentId, ev.label, labelOf(ev.type),
        ev.detail, ev.type, ev.examTitle
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [timeline, tQuery, tCategory]);

  const evidenceItems = useMemo(() => {
    const items = [];
    for (const row of decorated) {
      for (const ev of row._evidence) {
        items.push({
          ...ev,
          sessionId: row.sessionId,
          studentName: row.studentName,
          studentId: row.studentId,
          studentObjectId: row.studentObjectId,
          grade: row.grade,
          section: row.section
        });
      }
    }
    items.sort((a, b) => new Date(b.at) - new Date(a.at));
    const q = eQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((ev) => (
      [ev.studentName, ev.studentId, ev.label, labelOf(ev.type), ev.detail]
        .filter(Boolean).join(' ').toLowerCase().includes(q)
    ));
  }, [decorated, eQuery]);

  const drawerRow = drawerSessionId
    ? decorated.find((row) => String(row.sessionId) === String(drawerSessionId)) || null
    : null;

  // Close the drawer with Escape.
  useEffect(() => {
    if (!drawerRow) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !flagTarget) setDrawerSessionId('');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerRow, flagTarget]);

  const openStudentDrawer = useCallback((sessionId) => {
    if (!sessionId) return;
    setDrawerSessionId(String(sessionId));
  }, []);

  const selectView = (next) => {
    setView(next);
    if (next === 'timeline' && examId && !timelineLoadedRef.current && !timelineLoadingRef.current) {
      fetchTimeline();
    }
  };

  const openFlag = (row) => {
    setFlagTarget(row);
    setFlagNote('');
    setFlagError('');
  };

  const submitFlag = async () => {
    if (!flagTarget || !examId) return;
    setFlagBusy(true);
    setFlagError('');
    try {
      const note = flagNote.trim() || 'Flagged by invigilator';
      await api.post(`/admin/exams/${examId}/live/flag`, {
        sessionId: flagTarget.sessionId,
        note
      });
      showToast(`Flagged ${flagTarget.studentName || flagTarget.studentId} — added to the exam record`, 'ok');
      setFlagTarget(null);
      setFlagNote('');
      fetchLive();
      if (timelineLoadedRef.current) fetchTimeline();
    } catch (e) {
      setFlagError(e.response?.data?.error || 'Could not flag this student. Please try again.');
    } finally {
      setFlagBusy(false);
    }
  };

  const exportCsv = async () => {
    if (!examId) return;
    setExporting(true);
    try {
      const res = await api.get('/admin/proctor-report.csv', {
        params: { examId },
        responseType: 'blob'
      });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      const safeTitle = String(exam?.title || examId).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60);
      anchor.download = `proctor-report-${safeTitle}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast('Proctoring report downloaded', 'ok');
    } catch (e) {
      showToast(e.response?.data?.error || 'Could not export the proctoring report.', 'alert');
    } finally {
      setExporting(false);
    }
  };

  const statCards = [
    { key: 'all', label: 'Total sessions', value: effectiveCounts.total, hint: 'Assigned students', icon: 'users', tone: 'blue' },
    { key: 'live', label: 'Writing now', value: effectiveCounts.inProgress, hint: 'Active sessions', icon: 'activity', tone: 'green' },
    { key: 'submitted', label: 'Submitted', value: effectiveCounts.submitted, hint: 'Completed sittings', icon: 'checkCircle', tone: 'teal' },
    { key: 'flagged', label: 'With violations', value: effectiveCounts.withViolations, hint: 'Need review', icon: 'shield', tone: 'red' },
    { key: 'evidence', label: 'Evidence photos', value: effectiveCounts.evidenceCount, hint: 'Camera snapshots', icon: 'camera', tone: 'amber' }
  ];

  const examOptions = exams || [];

  return (
    <div className="em-shell">
      {toast && (
        <div className={`em-toast${toast.kind === 'alert' ? ' em-toast--alert' : ''}`} role="status">
          <Icon name={toast.kind === 'alert' ? 'shield' : 'checkCircle'} size={16} />
          <span>{toast.msg}</span>
        </div>
      )}

      <section className="em-head">
        <div className="em-head__main">
          <div className="em-head__titleline">
            <span className="em-kicker"><Icon name="monitor" size={13} /> Live proctoring</span>
            {examId && (
              <span className={`em-conn${online ? ' is-online' : ''}`}>
                <span className="em-conn__dot" /> {online ? 'Live connected' : 'Reconnecting…'}
              </span>
            )}
          </div>
          {onExamChange ? (
            <label className="em-exam-picker">
              <span>Exam</span>
              <select
                className="em-select"
                value={examId}
                disabled={examsLoading && examOptions.length === 0}
                onChange={(e) => onExamChange(e.target.value)}
                aria-label="Choose an exam to monitor"
              >
                <option value="">{examsLoading ? 'Loading exams…' : 'Choose an exam to monitor'}</option>
                {examOptions.map((ex) => (
                  <option key={ex._id} value={ex._id}>
                    {ex.title} (Grade {ex.gradeLevel}{ex.status ? ` · ${ex.status}` : ''})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <h2 className="em-head__title">{exam?.title || (loading ? 'Loading exam…' : 'Exam monitor')}</h2>
          )}
          {examId && exam && (
            <div className="em-head__meta">
              <span><Icon name="presentation" size={13} /> {exam.title}</span>
              <span>Grade {exam.gradeLevel}</span>
              {exam.durationMinutes ? <span>{exam.durationMinutes} min</span> : null}
              <span className={`em-status ${exam.status === 'active' ? 'is-live' : ''}`}>
                {exam.status === 'active' ? 'Exam open' : exam.status === 'closed' ? 'Closed' : exam.status || 'Draft'}
              </span>
            </div>
          )}
        </div>
        {examId && (
          <div className="em-head__actions">
            {lastSync && (
              <span className="em-sync">Updated {new Date(lastSync).toLocaleTimeString()}</span>
            )}
            <button type="button" className="em-btn" onClick={() => { fetchLive(); if (timelineLoadedRef.current) fetchTimeline(); }}>
              <Icon name="refresh" size={14} /> Refresh
            </button>
            <button type="button" className="em-btn" onClick={exportCsv} disabled={exporting}>
              <Icon name="download" size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}
            </button>
            {canOpenReport && (
              <Link className="em-btn" to={`${base}/proctor-report`}>
                <Icon name="scrollText" size={14} /> Full report
              </Link>
            )}
          </div>
        )}
      </section>

      {!examId && (
        <section className="em-panel">
          <EmptyState
            icon="monitor"
            title="Select an exam to start monitoring"
            hint="Choose a paper above to see live progress, proctoring events and camera evidence as students write."
          />
        </section>
      )}

      {examId && loading && board.length === 0 && !error && (
        <section className="em-panel">
          <div className="em-loading" role="status"><span className="spinner" /><span>Loading live exam data…</span></div>
        </section>
      )}

      {examId && error && (
        <div className="em-banner em-banner--error" role="alert">
          <Icon name="alertTriangle" size={16} />
          <span>{error}</span>
          <button type="button" className="em-btn em-btn--sm" onClick={fetchLive}>Try again</button>
        </div>
      )}

      {examId && !(loading && board.length === 0 && !error) && (
        <>
          <section className="em-stats" aria-label="Exam monitoring summary">
            {statCards.map((stat) => (
              <button
                key={stat.key}
                type="button"
                className={`em-stat em-stat--${stat.tone}${filter === stat.key ? ' is-active' : ''}`}
                onClick={() => setFilter(stat.key)}
                aria-pressed={filter === stat.key}
              >
                <span className="em-stat__icon"><Icon name={stat.icon} size={17} /></span>
                <span className="em-stat__copy">
                  <span className="em-stat__label">{stat.label}</span>
                  <span className="em-stat__value">{stat.value}</span>
                  <span className="em-stat__hint">{stat.hint}</span>
                </span>
              </button>
            ))}
          </section>

          <nav className="em-tabs" aria-label="Monitoring views">
            <button type="button" className={`em-tab${view === 'board' ? ' is-active' : ''}`} onClick={() => selectView('board')}>
              <Icon name="users" size={14} /> Live board
              <span className="em-tab__count">{decorated.length}</span>
            </button>
            <button type="button" className={`em-tab${view === 'timeline' ? ' is-active' : ''}`} onClick={() => selectView('timeline')}>
              <Icon name="activity" size={14} /> Activity timeline
              {timelineLoaded && <span className="em-tab__count">{timeline.length}</span>}
            </button>
            <button type="button" className={`em-tab${view === 'evidence' ? ' is-active' : ''}`} onClick={() => selectView('evidence')}>
              <Icon name="camera" size={14} /> Camera evidence
              <span className="em-tab__count">{evidenceCount}</span>
            </button>
          </nav>

          {view === 'board' && (
            <section className="em-panel">
              <div className="em-toolbar">
                <label className="em-search">
                  <Icon name="search" size={15} />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search student name or ID…"
                    aria-label="Search students"
                  />
                </label>
                <label className="em-mini-select">
                  <span>Show</span>
                  <select className="em-select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter students">
                    <option value="all">All students</option>
                    <option value="live">Writing now</option>
                    <option value="submitted">Submitted</option>
                    <option value="flagged">With violations</option>
                    <option value="evidence">Has evidence photo</option>
                  </select>
                </label>
                <label className="em-mini-select">
                  <span>Sort</span>
                  <select className="em-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort students">
                    <option value="risk">Highest risk first</option>
                    <option value="name">Name A–Z</option>
                    <option value="progress">Progress</option>
                    <option value="score">Live score</option>
                  </select>
                </label>
                <span className="em-toolbar__count">
                  {visibleRows.length} of {decorated.length} student{decorated.length === 1 ? '' : 's'}
                </span>
              </div>

              {decorated.length === 0 ? (
                <EmptyState
                  icon="users"
                  title="No students have started this exam yet"
                  hint="The board updates automatically as soon as a student opens the paper."
                />
              ) : visibleRows.length === 0 ? (
                <EmptyState
                  icon="search"
                  title="No students match these filters"
                  hint="Try clearing the search or choosing another status."
                  action={(
                    <button type="button" className="em-btn em-btn--sm" onClick={() => { setQuery(''); setFilter('all'); }}>
                      Clear filters
                    </button>
                  )}
                />
              ) : (
                <div className="em-board">
                  {visibleRows.map((row) => {
                    const statusLive = row.status === 'in_progress';
                    const latestEv = row._latestEvent;
                    const timeLeft = row._timeLeftSeconds;
                    const urgentTime = statusLive && timeLeft != null && timeLeft <= 300;
                    return (
                      <article key={row.sessionId} className={`em-card em-card--${row._risk.tone} em-card--${statusLive ? 'live' : 'done'}`}>
                        <header className="em-card__top">
                          <span className="em-avatar" aria-hidden="true">{initialsOf(row.studentName, row.studentId)}</span>
                          <div className="em-card__identity">
                            <strong>{row.studentName || row.studentId}</strong>
                            <span>
                              {row.studentId}
                              {row.grade ? ` · Grade ${row.grade}` : ''}
                              {row.section ? ` · Sec ${row.section}` : ''}
                            </span>
                          </div>
                          <span className={`em-pill ${statusLive ? 'em-pill--live' : 'em-pill--gray'}`}>
                            {statusLive ? <><span className="em-pill__dot" /> LIVE</> : 'Submitted'}
                          </span>
                        </header>

                        <div className="em-card__badges">
                          <span className={`em-pill em-pill--risk-${row._risk.tone}`}>{row._risk.label}</span>
                          <span className={`em-pill ${row.cheatFlags > 3 ? 'em-pill--red' : row.cheatFlags > 0 ? 'em-pill--amber' : 'em-pill--gray'}`}>
                            <Icon name="shield" size={12} /> {row.cheatFlags} flag{row.cheatFlags === 1 ? '' : 's'}
                          </span>
                          {row.calculatorUnlocked ? (
                            <span className="em-pill em-pill--amber">Calculator ×{row.calculatorUnlocks || 0}</span>
                          ) : (
                            <span className="em-pill em-pill--gray">Calculator locked</span>
                          )}
                        </div>

                        <div className="em-card__metrics">
                          <div className="em-metric">
                            <span>Live score</span>
                            <strong className={row.total > 0 && Number(row.score) < 50 ? 'is-low' : ''}>
                              {row.total > 0 ? `${row.score}%` : '—'}
                            </strong>
                            {row.total > 0 && <small>{row.earned}/{row.total} pts</small>}
                          </div>
                          <div className="em-metric">
                            <span>Answered</span>
                            <strong>{row.answered}<small> / {row.total}</small></strong>
                            <div className="em-progress" aria-hidden="true">
                              <span style={{ width: `${row._progress}%` }} />
                            </div>
                          </div>
                          <div className="em-metric">
                            <span>Elapsed</span>
                            <strong className="is-mono">{fmtClock(row._elapsedSeconds)}</strong>
                            {statusLive && timeLeft != null ? (
                              <small className={urgentTime ? 'is-urgent' : ''}>
                                {timeLeft > 0 ? `${fmtClock(timeLeft)} left` : 'Time is up'}
                              </small>
                            ) : (
                              <small>{row.status === 'in_progress' ? 'Writing' : 'Finished'}</small>
                            )}
                          </div>
                        </div>

                        {(latestEv || row._latestEvidence) && (
                          <div className="em-card__signal">
                            {row._latestEvidence && (
                              <EvidenceThumb
                                url={row._latestEvidence.evidenceUrl}
                                width={54}
                                height={42}
                                alt={row._latestEvidence.label || 'Latest camera evidence'}
                              />
                            )}
                            {latestEv ? (
                              <div className="em-card__signal-copy">
                                <span className="em-card__signal-label">
                                  {latestEv.label || labelOf(latestEv.type)}
                                </span>
                                <span className="em-card__signal-time">
                                  {fmtDateTime(latestEv.at)}
                                  {row._events.length > 1 ? ` · ${row._events.length} events` : ''}
                                </span>
                              </div>
                            ) : (
                              <div className="em-card__signal-copy">
                                <span className="em-card__signal-label">Camera evidence available</span>
                                <span className="em-card__signal-time">{row._evidence.length} snapshot{row._evidence.length === 1 ? '' : 's'}</span>
                              </div>
                            )}
                          </div>
                        )}

                        <footer className="em-card__actions">
                          <button type="button" className="em-btn em-btn--primary em-btn--sm" onClick={() => openStudentDrawer(row.sessionId)}>
                            <Icon name="eye" size={14} /> Review
                          </button>
                          <button type="button" className="em-btn em-btn--sm em-btn--danger-ghost" onClick={() => openFlag(row)}>
                            <Icon name="shield" size={14} /> Flag
                          </button>
                          {canOpenStudentFile && row.studentObjectId && (
                            <Link className="em-btn em-btn--sm em-btn--ghost" to={`${base}/student-edit/${row.studentObjectId}#student-exam-evidence`} title="Open the student's file and exam evidence">
                              <Icon name="user" size={14} /> Student file
                            </Link>
                          )}
                        </footer>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {view === 'timeline' && (
            <section className="em-panel">
              <div className="em-toolbar">
                <label className="em-search">
                  <Icon name="search" size={15} />
                  <input
                    type="search"
                    value={tQuery}
                    onChange={(e) => setTQuery(e.target.value)}
                    placeholder="Search student, event or detail…"
                    aria-label="Search proctoring events"
                  />
                </label>
                <label className="em-mini-select">
                  <span>Type</span>
                  <select className="em-select" value={tCategory} onChange={(e) => setTCategory(e.target.value)} aria-label="Filter event type">
                    <option value="all">All events</option>
                    <option value="serious">Serious only</option>
                    <option value="camera">Camera</option>
                    <option value="focus">Focus &amp; navigation</option>
                    <option value="input">Clipboard &amp; shortcuts</option>
                    <option value="flag">Invigilator flags</option>
                  </select>
                </label>
                <span className="em-toolbar__count">
                  {timelineEvents.length} of {timeline.length} event{timeline.length === 1 ? '' : 's'}
                </span>
                <button type="button" className="em-btn em-btn--sm" onClick={fetchTimeline} disabled={timelineLoading}>
                  <Icon name="refresh" size={13} /> Refresh
                </button>
              </div>
              {timelineLoading && timeline.length === 0 ? (
                <div className="em-loading" role="status"><span className="spinner" /><span>Loading timeline…</span></div>
              ) : timeline.length === 0 ? (
                <EmptyState
                  icon="activity"
                  title="No proctoring events recorded yet"
                  hint="Focus changes, clipboard activity, camera alerts and invigilator flags will appear here."
                />
              ) : timelineEvents.length === 0 ? (
                <EmptyState
                  icon="search"
                  title="No events match these filters"
                  hint="Clear the search or choose another event type."
                  action={(
                    <button type="button" className="em-btn em-btn--sm" onClick={() => { setTQuery(''); setTCategory('all'); }}>
                      Clear filters
                    </button>
                  )}
                />
              ) : (
                <div className="em-events">
                  {timelineEvents.map((ev, idx) => (
                    <EventRow
                      key={`${ev.sessionId || 'ev'}-${ev.at || idx}-${idx}`}
                      ev={ev}
                      onOpenStudent={openStudentDrawer}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {view === 'evidence' && (
            <section className="em-panel">
              <div className="em-toolbar">
                <label className="em-search">
                  <Icon name="search" size={15} />
                  <input
                    type="search"
                    value={eQuery}
                    onChange={(e) => setEQuery(e.target.value)}
                    placeholder="Search evidence by student or event…"
                    aria-label="Search camera evidence"
                  />
                </label>
                <span className="em-toolbar__count">
                  {evidenceItems.length} photo{evidenceItems.length === 1 ? '' : 's'} attached to student records
                </span>
              </div>
              {evidenceItems.length === 0 ? (
                <EmptyState
                  icon="camera"
                  title={eQuery ? 'No evidence matches this search' : 'No camera evidence captured'}
                  hint={eQuery
                    ? 'Try another student name or event label.'
                    : 'Phone detections captured by the exam camera appear here and are attached to the student file automatically.'}
                />
              ) : (
                <div className="em-gallery">
                  {evidenceItems.map((ev, idx) => (
                    <article key={`${ev.sessionId}-${ev.at || idx}-${idx}`} className="em-shot">
                      <EvidenceThumb
                        url={ev.evidenceUrl}
                        width="100%"
                        height={168}
                        alt={ev.label || 'Camera evidence'}
                        buttonStyle={{ width: '100%', borderRadius: 12 }}
                      />
                      <div className="em-shot__body">
                        <span className="em-pill em-pill--red">{ev.label || labelOf(ev.type)}</span>
                        <button type="button" className="em-linkbtn em-shot__name" onClick={() => openStudentDrawer(ev.sessionId)}>
                          {ev.studentName || ev.studentId}
                        </button>
                        <span className="em-shot__meta">
                          {ev.studentId}{ev.grade ? ` · Grade ${ev.grade}` : ''}{ev.section ? ` · Sec ${ev.section}` : ''}
                        </span>
                        <span className="em-shot__meta">{fmtDateTime(ev.at)}</span>
                        {ev.detail && <span className="em-shot__detail">{ev.detail}</span>}
                        <div className="em-shot__actions">
                          <button type="button" className="em-btn em-btn--sm" onClick={() => openStudentDrawer(ev.sessionId)}>
                            <Icon name="eye" size={13} /> Review student
                          </button>
                          {canOpenStudentFile && ev.studentObjectId && (
                            <Link className="em-btn em-btn--sm em-btn--ghost" to={`${base}/student-edit/${ev.studentObjectId}#student-exam-evidence`}>
                              <Icon name="user" size={13} /> Student file
                            </Link>
                          )}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {drawerRow && (
        <div
          className="em-drawer-layer"
          role="presentation"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setDrawerSessionId(''); }}
        >
          <aside className="em-drawer" role="dialog" aria-modal="true" aria-label={`${drawerRow.studentName || drawerRow.studentId} monitoring details`}>
            <header className="em-drawer__head">
              <span className="em-avatar em-avatar--lg" aria-hidden="true">{initialsOf(drawerRow.studentName, drawerRow.studentId)}</span>
              <div className="em-drawer__identity">
                <h2>{drawerRow.studentName || drawerRow.studentId}</h2>
                <p>
                  {drawerRow.studentId}
                  {drawerRow.grade ? ` · Grade ${drawerRow.grade}` : ''}
                  {drawerRow.section ? ` · Section ${drawerRow.section}` : ''}
                </p>
                <div className="em-drawer__pills">
                  <span className={`em-pill ${drawerRow.status === 'in_progress' ? 'em-pill--live' : 'em-pill--gray'}`}>
                    {drawerRow.status === 'in_progress' ? 'Writing now' : 'Submitted'}
                  </span>
                  <span className={`em-pill em-pill--risk-${drawerRow._risk.tone}`}>{drawerRow._risk.label}</span>
                </div>
              </div>
              <button type="button" className="em-iconbtn" onClick={() => setDrawerSessionId('')} aria-label="Close student details">
                <Icon name="x" size={17} />
              </button>
            </header>

            <div className="em-drawer__body">
              <div className="em-drawer__actions">
                <button type="button" className="em-btn em-btn--danger" onClick={() => openFlag(drawerRow)}>
                  <Icon name="shield" size={14} /> Flag student
                </button>
                {canOpenStudentFile && drawerRow.studentObjectId && (
                  <Link className="em-btn em-btn--primary" to={`${base}/student-edit/${drawerRow.studentObjectId}#student-exam-evidence`}>
                    <Icon name="user" size={14} /> Open student file
                  </Link>
                )}
              </div>

              <div className="em-drawer__stats">
                <div className="em-dstat">
                  <span>Live score</span>
                  <strong className={drawerRow.total > 0 && Number(drawerRow.score) < 50 ? 'is-low' : ''}>
                    {drawerRow.total > 0 ? `${drawerRow.score}%` : '—'}
                  </strong>
                  <small>{drawerRow.total > 0 ? `${drawerRow.earned} / ${drawerRow.total} pts` : 'No marks yet'}</small>
                </div>
                <div className="em-dstat">
                  <span>Answered</span>
                  <strong>{drawerRow.answered} <small>/ {drawerRow.total}</small></strong>
                  <div className="em-progress" aria-hidden="true">
                    <span style={{ width: `${drawerRow._progress}%` }} />
                  </div>
                </div>
                <div className="em-dstat">
                  <span>Elapsed</span>
                  <strong className="is-mono">{fmtClock(drawerRow._elapsedSeconds)}</strong>
                  <small>
                    {drawerRow.status === 'in_progress' && drawerRow._timeLeftSeconds != null
                      ? (drawerRow._timeLeftSeconds > 0 ? `${fmtClock(drawerRow._timeLeftSeconds)} left` : 'Time is up')
                      : (drawerRow.startTime ? `Started ${new Date(drawerRow.startTime).toLocaleTimeString()}` : '—')}
                  </small>
                </div>
                <div className="em-dstat">
                  <span>Violations</span>
                  <strong>{drawerRow.cheatFlags}</strong>
                  <small>{drawerRow._evidence.length} evidence photo{drawerRow._evidence.length === 1 ? '' : 's'}</small>
                </div>
              </div>

              <section className="em-drawer__section">
                <div className="em-drawer__section-head">
                  <h3><Icon name="camera" size={15} /> Camera evidence</h3>
                  <span>{drawerRow._evidence.length}</span>
                </div>
                {drawerRow._evidence.length === 0 ? (
                  <p className="em-muted">No camera photos were captured for this sitting.</p>
                ) : (
                  <div className="em-drawer__evidence">
                    {drawerRow._evidence.map((ev, idx) => (
                      <div className="em-drawer__shot" key={`${ev.at || idx}-${idx}`}>
                        <EvidenceThumb
                          url={ev.evidenceUrl}
                          width={190}
                          height={142}
                          alt={ev.label || 'Camera evidence'}
                          buttonStyle={{ borderRadius: 10 }}
                        />
                        <div>
                          <span className="em-pill em-pill--red">{ev.label || labelOf(ev.type)}</span>
                          <span className="em-drawer__shot-time">{fmtDateTime(ev.at)}</span>
                          {ev.detail && <span className="em-drawer__shot-detail">{ev.detail}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <p className="em-drawer__note">
                  Camera evidence is stored privately and shown on the student&apos;s file as well.
                </p>
              </section>

              <section className="em-drawer__section">
                <div className="em-drawer__section-head">
                  <h3><Icon name="activity" size={15} /> Activity timeline</h3>
                  <span>{drawerRow._events.length}</span>
                </div>
                {drawerRow._events.length === 0 ? (
                  <p className="em-muted">No proctoring events recorded for this sitting.</p>
                ) : (
                  <div className="em-events em-events--compact">
                    {drawerRow._events.map((ev, idx) => (
                      <EventRow key={`${ev.at || idx}-${idx}`} ev={ev} showStudent={false} />
                    ))}
                  </div>
                )}
              </section>
            </div>
          </aside>
        </div>
      )}

      <FlagDialog
        target={flagTarget}
        note={flagNote}
        setNote={setFlagNote}
        error={flagError}
        busy={flagBusy}
        onCancel={() => { if (!flagBusy) { setFlagTarget(null); setFlagError(''); } }}
        onSubmit={submitFlag}
      />
    </div>
  );
}
