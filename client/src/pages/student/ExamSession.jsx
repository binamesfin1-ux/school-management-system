import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api, { WS_URL } from '../../api';
import { useAuth } from '../../context/AuthContext';
import ExamCalculator from '../../components/ExamCalculator';
import CalculatorUnlock from '../../components/CalculatorUnlock';
import Markdown from '../../components/studio/Markdown';
import Modal from '../../components/ui/Modal';
import {
  isExamShell,
  setExamActive,
  markShellAlive,
  onShellLifecycle,
  onShellFlush,
  onExamShellCameraWarning,
  onExamShellViolation,
  nativeLifecycleEvent,
  checkExamShellCamera
} from '../../utils/examShell';
import '../pages.css';

export default function ExamSession() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const { session: authSession } = useAuth();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState({});
  const [remaining, setRemaining] = useState(0);
  const [syncStatus, setSyncStatus] = useState('synced');
  const [showViolation, setShowViolation] = useState(false);
  const [violationDetail, setViolationDetail] = useState('');
  const [violationCount, setViolationCount] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  // Calculator state mirrors what the server reported for this exam. The panel
  // renders only while `calculatorOpen` is true, which is set exclusively by a
  // successful unlock response — so hiding it never depends on the network.
  const [calculator, setCalculator] = useState(null);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  // Exam-entry gate. New exams are password protected: the GET /session read
  // refuses to open a paper until its start password (told to the class at the
  // exam center) has been verified, so until then no session exists, no timer
  // runs and no WebSocket/proctoring listeners attach.
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [entryPassword, setEntryPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [starting, setStarting] = useState(false);
  // Proctoring gates. `monitoringAck` is the student's in-page acknowledgement of
  // the monitoring notice before the paper is shown. `extensionState` tracks the
  // optional browser extension: 'checking' until the handshake has had a moment,
  // then 'present' or 'missing'. It only gates an exam whose creator demanded it.
  const [monitoringAck, setMonitoringAck] = useState(false);
  const [extensionState, setExtensionState] = useState('checking');
  // Camera availability gate for the desktop shell. A proctored exam cannot
  // open without a working camera; the browser deployment keeps its existing
  // behaviour because it has no hidden monitor.
  const [cameraCheck, setCameraCheck] = useState({ state: 'idle', reason: '' });
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [cameraWarning, setCameraWarning] = useState(null);

  const wsRef = useRef(null);
  const timerRef = useRef(null);
  const syncTimerRef = useRef(null);
  const syncCounterRef = useRef(0);
  const lastSyncRef = useRef(0);
  const sessionDataRef = useRef(null);
  const idleTimerRef = useRef(null);
  const idleCheckRef = useRef(null);
  // Mirrors of state that callbacks/effects read but must not close over, so a
  // violation, the countdown or a socket message never submits a stale answer
  // set (the classic "auto-submit sends {}" bug).
  const answersRef = useRef({});
  const submittedRef = useRef(false);
  const violationCountRef = useRef(0);
  const violationTimeoutRef = useRef(null);
  const extensionPingedRef = useRef(false);
  const missingReportedRef = useRef(false);

  const sendWS = useCallback((type, payload) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type, ...payload }));
      return true;
    }
    return false;
  }, []);

  // Report one proctoring observation. Prefers the realtime socket (instant on
  // the invigilator's live board); falls back to the REST ingest endpoint -- the
  // same one the browser extension uses -- so a signal is never lost just
  // because the socket happened to be reconnecting. REPORT-ONLY: nothing here
  // submits, grades or fails the paper.
  const reportEvent = useCallback((type, extra) => {
    const sid = sessionDataRef.current?.session?._id;
    if (!sid) return;
    const sent = sendWS('exam_event', { sessionId: sid, event: type, ...extra });
    if (!sent) {
      api.post('/exams/proctor/events', { sessionId: sid, events: [{ type, ...extra }] }, { silent: true }).catch(() => {});
    }
  }, [sendWS]);

  // Push what is on screen to the server immediately. The native shell asks for
  // this before Windows closes the app and whenever focus is taken away, on top
  // of the regular five-second sync. Never throws: a failed flush keeps the
  // answers in state and the next sync retries them.
  const flushAnswers = useCallback(() => {
    const sid = sessionDataRef.current?.session?._id;
    if (!sid || submittedRef.current) return Promise.resolve();
    return api.post('/exams/sync', {
      sessionId: sid,
      elapsedSeconds: syncCounterRef.current,
      answers: answersRef.current
    }, { silent: true }).catch(() => {});
  }, []);

  // The single submit path, declared before anything that can trigger it and
  // reading the live answers from a ref rather than a captured snapshot.
  const submitExam = useCallback(async () => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    setSubmitted(true);
    setConfirmSubmitOpen(false);
    clearInterval(timerRef.current);
    clearInterval(syncTimerRef.current);
    const sid = sessionDataRef.current?.session?._id;
    let destination = `/student/exam-result/${sid}`;
    try {
      if (sid) {
        await api.post('/exams/sync', { sessionId: sid, elapsedSeconds: syncCounterRef.current, answers: answersRef.current });
        await api.post('/exams/submit', { sessionId: sid });
      }
    } catch {
      destination = '/student/exams';
    }
    // Only a finished submission releases the app-wide exam lock.
    setExamActive(false);
    navigate(destination);
  }, [navigate]);

  // A manual submit opens the in-page confirmation. Native window.confirm is
  // avoided because the shell treats it as a separate focused window: its
  // focus guard steals the click back and the student has to click repeatedly.
  const handleSubmit = useCallback((auto = false) => {
    if (submittedRef.current) return;
    if (!auto) {
      setConfirmSubmitOpen(true);
      return;
    }
    void submitExam();
  }, [submitExam]);

  const showViolationNotice = useCallback((detail = '') => {
    setViolationDetail(detail);
    setShowViolation(true);
    if (violationTimeoutRef.current) clearTimeout(violationTimeoutRef.current);
    violationTimeoutRef.current = setTimeout(() => setShowViolation(false), 3000);
  }, []);

  const recordViolation = useCallback((reason, extra) => {
    // Compute the next count outside the updater: the updater must stay pure
    // (StrictMode runs it twice), so no socket send may live inside it.
    const next = violationCountRef.current + 1;
    violationCountRef.current = next;
    setViolationCount(next);
    reportEvent(reason, extra);
    showViolationNotice();
    // Deliberately no auto-submit: the student is warned, and the invigilator
    // decides. A count never fails a paper on its own.
  }, [reportEvent, showViolationNotice]);

  // A violation already reported by the native shell (covered/dark camera,
  // phone detected by the hidden monitor). It is on the server already, so
  // only update the student's count and show the same ACTIVITY RECORDED notice;
  // reporting it again from the page would double the server count.
  const recordNativeViolation = useCallback((detail) => {
    const next = violationCountRef.current + 1;
    violationCountRef.current = next;
    setViolationCount(next);
    showViolationNotice(detail);
  }, [showViolationNotice]);

  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (idleCheckRef.current) clearInterval(idleCheckRef.current);
    idleTimerRef.current = setTimeout(() => {
      let idleSec = 0;
      idleCheckRef.current = setInterval(() => {
        idleSec += 30;
        if (idleSec >= 180) {
          recordViolation('idle');
          clearInterval(idleCheckRef.current);
        }
      }, 30000);
    }, 180000);
  }, [recordViolation]);

  const handleInteract = useCallback(() => {
    resetIdleTimer();
  }, [resetIdleTimer]);

  // Lift a session response (resumed or freshly started) into component state.
  // Shared by the initial GET and the POST /start flow so both paths land a
  // student in exactly the same place.
  const adoptSession = (d) => {
    setData(d);
    setRemaining(d.remainingSeconds || 0);
    const saved = {};
    if (d.savedAnswers) {
      Object.entries(d.savedAnswers).forEach(([qid, val]) => { saved[qid] = val; });
    }
    setAnswers(saved);
    answersRef.current = saved;
    sessionDataRef.current = d;
    // Adopt the server's view of the calculator. A reload mid-exam should
    // come back with the panel still open if the student had unlocked it.
    if (d.calculator) {
      setCalculator(d.calculator);
      setCalculatorOpen(!!d.calculator.unlocked);
    }
  };

  useEffect(() => {
    setLoading(true);
    setLoadError('');
    api.get(`/exams/${examId}/session`)
      .then((res) => {
        const d = res.data;
        if (d.needsPassword) {
          setPasswordRequired(true);
          return;
        }
        adoptSession(d);
      })
      .catch((err) => {
        // Keep the student on this page and show why the paper could not open
        // (closed exam, shell gate, another device, temporary outage) instead
        // of silently bouncing back to the exam list.
        setLoadError(err?.response?.data?.error || 'Could not open this exam. Check your connection and try again.');
      })
      .finally(() => setLoading(false));
  }, [examId, loadAttempt]);

  const handleStart = async (e) => {
    e.preventDefault();
    if (!entryPassword.trim()) { setPasswordError('Enter the exam password.'); return; }
    setStarting(true);
    setPasswordError('');
    try {
      const res = await api.post(`/exams/${examId}/start`, { password: entryPassword.trim() });
      setPasswordRequired(false);
      setEntryPassword('');
      adoptSession(res.data);
    } catch (err) {
      setPasswordError(err?.response?.data?.error || 'Could not start the exam. Try again.');
    } finally {
      setStarting(false);
    }
  };

  // Keep the ref the submit path reads in step with the latest answers.
  useEffect(() => { answersRef.current = answers; }, [answers]);

  useEffect(() => {
    if (!data) return;
    const token = localStorage.getItem('token') || authSession?.token || '';
    const ws = new WebSocket(`${WS_URL}?token=${token}&portal=student`);
    wsRef.current = ws;

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'exam_timer_sync' && msg.remainingSeconds != null) {
          setRemaining(msg.remainingSeconds);
        } else if (msg.type === 'exam_ended') {
          handleSubmit(true);
        } else if (msg.type === 'exam_extended') {
          setRemaining((prev) => prev + (msg.addSeconds || 0));
        } else if (msg.type === 'exam_force_submit') {
          handleSubmit(true);
        }
      } catch {}
    };

    ws.onerror = () => {};
    ws.onclose = () => {};

    return () => {
      try { ws.close(); } catch {}
    };
  }, [data, authSession, handleSubmit]);

  // Countdown. The updater only computes the next value; the actual auto-submit
  // runs in the effect below when the clock reaches zero, so it stays pure.
  useEffect(() => {
    if (!data || submitted) return;
    timerRef.current = setInterval(() => {
      setRemaining((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timerRef.current);
  }, [data, submitted]);

  useEffect(() => {
    if (!data || submitted) return;
    if (remaining <= 0) handleSubmit(true);
  }, [remaining, data, submitted, handleSubmit]);

  useEffect(() => {
    if (!data || submitted) return;
    syncTimerRef.current = setInterval(() => {
      const now = Date.now();
      if (now - lastSyncRef.current < 5000) return;
      lastSyncRef.current = now;
      syncCounterRef.current++;
      // A cheap liveness stamp for the shell's forced-exit report: if this app
      // is killed, the next launch can say how recently the paper was alive.
      markShellAlive();
      const sid = sessionDataRef.current?.session?._id;
      if (sid) {
        setSyncStatus('syncing');
        api.post('/exams/sync', {
          sessionId: sid,
          elapsedSeconds: syncCounterRef.current,
          answers: answersRef.current
        }, { silent: true }).then(() => {
          setSyncStatus('synced');
        }).catch(() => {
          setSyncStatus('error');
        });
      }
    }, 5000);
    return () => clearInterval(syncTimerRef.current);
  }, [data, submitted]);

  // Browser-extension handshake. The extension's content script stamps a
  // data-attribute on <html> and fires an event; either is enough to know the
  // tab/URL coverage is present. Nothing here is required unless the exam's
  // creator asked for it (see requireProctorExtension below).
  useEffect(() => {
    if (!data) return;
    const check = () => {
      const version = document.documentElement.getAttribute('data-eduos-proctor');
      if (!version) return;
      setExtensionState('present');
      const sid = sessionDataRef.current?.session?._id;
      if (sid && !extensionPingedRef.current) {
        extensionPingedRef.current = true;
        api.post('/exams/proctor/extension-ping', { sessionId: sid, version }, { silent: true }).catch(() => {
          extensionPingedRef.current = false;
        });
      }
    };
    const onReady = () => check();
    window.addEventListener('eduos-proctor-ready', onReady);
    check();
    const iv = setInterval(check, 1500);
    // Give the handshake a moment before calling it missing, so a slow content
    // script never flashes a false "install it" screen.
    const settle = setTimeout(() => {
      if (!document.documentElement.getAttribute('data-eduos-proctor')) setExtensionState('missing');
    }, 2500);
    return () => {
      window.removeEventListener('eduos-proctor-ready', onReady);
      clearInterval(iv);
      clearTimeout(settle);
    };
  }, [data]);

  // Record once that a required extension was absent, so the report shows the
  // gap rather than a misleadingly clean sitting.
  useEffect(() => {
    if (extensionState !== 'missing') return;
    if (data?.exam?.requireProctorExtension !== true) return;
    if (missingReportedRef.current) return;
    missingReportedRef.current = true;
    reportEvent('extension_missing');
  }, [extensionState, data, reportEvent]);

  // Proctoring signal listeners. All of this is REPORT-ONLY.
  useEffect(() => {
    if (!data || submitted) return;
    if (data.exam?.proctorEnabled === false) return;
    const onVis = () => { if (document.hidden) recordViolation('tab_switch'); };
    const onBlur = () => recordViolation('window_blur');
    const onCopy = (e) => { e.preventDefault(); recordViolation('copy'); };
    const onCut = (e) => { e.preventDefault(); recordViolation('cut'); };
    const onPaste = (e) => { e.preventDefault(); recordViolation('paste'); };
    const onCtx = (e) => { e.preventDefault(); recordViolation('context_menu'); };
    const onFullscreen = () => { if (!document.fullscreenElement) recordViolation('fullscreen_exit'); };
    // Only the shortcuts not already covered by the clipboard events above.
    const onKey = (e) => {
      const k = e.key;
      let combo = '';
      if (k === 'F12') combo = 'F12';
      else if (k === 'PrintScreen') combo = 'PrintScreen';
      else if ((e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C'].includes(k.toUpperCase())) combo = `Ctrl+Shift+${k.toUpperCase()}`;
      else if ((e.ctrlKey || e.metaKey) && k.toUpperCase() === 'U') combo = 'Ctrl+U';
      else if ((e.ctrlKey || e.metaKey) && k.toUpperCase() === 'P') combo = 'Ctrl+P';
      if (combo) {
        e.preventDefault();
        recordViolation('shortcut', { keyCombo: combo });
      }
    };

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    document.addEventListener('contextmenu', onCtx);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousemove', handleInteract);
    document.addEventListener('keydown', handleInteract);
    document.addEventListener('click', handleInteract);

    resetIdleTimer();

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('contextmenu', onCtx);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousemove', handleInteract);
      document.removeEventListener('keydown', handleInteract);
      document.removeEventListener('click', handleInteract);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (idleCheckRef.current) clearInterval(idleCheckRef.current);
      if (violationTimeoutRef.current) clearTimeout(violationTimeoutRef.current);
    };
  }, [data, submitted, recordViolation, resetIdleTimer, handleInteract]);

  // Verify the camera before a proctored desktop sitting can open. The hidden
  // monitor cannot silently run without hardware: a missing camera, an OS
  // privacy block or a camera already in use blocks the paper with a retryable
  // message instead.
  useEffect(() => {
    if (!data || submitted) return undefined;
    if (data.exam?.proctorEnabled === false) {
      setCameraCheck({ state: 'not-required', reason: '' });
      return undefined;
    }
    if (!isExamShell) {
      setCameraCheck({ state: 'not-required', reason: '' });
      return undefined;
    }
    let cancelled = false;
    setCameraCheck({ state: 'checking', reason: '' });
    checkExamShellCamera({ proctorEnabled: true }).then((result) => {
      if (cancelled) return;
      if (result && result.ok === true) {
        setCameraCheck({ state: 'ok', reason: '' });
      } else {
        setCameraCheck({
          state: 'failed',
          reason: (result && typeof result.reason === 'string' && result.reason) || 'camera-unavailable'
        });
      }
    });
    return () => { cancelled = true; };
  }, [data, submitted, cameraAttempt]);

  // Tell the native exam shell that a paper is on screen. In a browser every
  // helper here is a no-op. This is what turns on the kiosk window,
  // always-on-top, the close guard and the app-switch block while the paper is
  // open; it is cleared on submit and unmount so the machine is never trapped.
  useEffect(() => {
    if (!data || submitted) return;
    const proctorOn = data.exam?.proctorEnabled !== false;
    if (proctorOn && isExamShell && cameraCheck.state !== 'ok') return;
    if (proctorOn && data.exam?.requireProctorExtension === true && extensionState !== 'present') return;
    if (proctorOn && !data.session?.monitoringConsentAt && !monitoringAck) return;
    setExamActive(true, {
      sessionId: data.session?._id,
      examId: data.session?.examId || data.exam?._id || examId,
      studentId:
        data.session?.studentId ||
        authSession?.student_id ||
        authSession?.student?.student_id,
      authToken: localStorage.getItem('token') || authSession?.token || '',
      proctorEnabled: proctorOn
    });
  }, [data, submitted, monitoringAck, extensionState, authSession, examId, cameraCheck.state]);

  // The guard stays on until submitExam() explicitly releases it, even if the
  // page is unmounted by an attempted route change during the paper.

  // Native shell observations and its flush request. The page already reports
  // blur/minimize/visibility itself, so nativeLifecycleEvent returns null for
  // those; they still trigger an immediate save. Shell-only signals (refused
  // close, blocked shortcut, popup, second launch) go to the same proctoring
  // catalogue as a page event.
  useEffect(() => {
    if (!data || submitted) return undefined;
    const offLifecycle = onShellLifecycle((kind) => {
      if (kind === 'screen-lock' || kind === 'suspend' || kind === 'session-end'
        || kind === 'blur' || kind === 'minimize' || kind === 'hide') {
        flushAnswers();
        return;
      }
      const event = nativeLifecycleEvent(kind);
      if (event) reportEvent(event.type, { detail: event.detail });
    });
    const offFlush = onShellFlush(() => flushAnswers());
    return () => {
      offLifecycle();
      offFlush();
    };
  }, [data, submitted, flushAnswers, reportEvent]);

  // Native camera-monitor warnings. The hidden monitor reports a covered,
  // dark or disconnected view to the invigilator; showing the same warning here
  // lets the student uncover the lens or turn on a light before it continues.
  useEffect(() => {
    if (!data || submitted) return undefined;
    if (data.exam?.proctorEnabled === false) return undefined;
    return onExamShellCameraWarning((payload) => {
      const detail = payload && typeof payload.detail === 'string' ? payload.detail.trim() : '';
      if (!detail) {
        setCameraWarning(null);
        return;
      }
      setCameraWarning({
        reason: payload && typeof payload.reason === 'string' ? payload.reason : 'camera-blocked',
        detail
      });
    });
  }, [data, submitted]);

  // Camera observations the native shell has already recorded as violations:
  // covered/dark view and phone detected in frame. The page shows the same
  // ACTIVITY RECORDED notice as for blur/copy/shortcut events.
  useEffect(() => {
    if (!data || submitted) return undefined;
    if (data.exam?.proctorEnabled === false) return undefined;
    return onExamShellViolation((payload) => {
      const detail = payload && typeof payload.detail === 'string' ? payload.detail.trim() : '';
      if (!detail) return;
      recordNativeViolation(detail);
    });
  }, [data, submitted, recordNativeViolation]);

  const acknowledgeMonitoring = async () => {
    const sid = sessionDataRef.current?.session?._id;
    try {
      if (sid) await api.post('/exams/proctor/consent', { sessionId: sid });
    } catch { /* best-effort: the notice was shown regardless */ }
    setMonitoringAck(true);
  };

  if (loading) return <div className="page"><div className="spinner" /></div>;
  if (loadError) return (
    <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
      <div className="glass card" style={{ maxWidth: 480, width: '100%', padding: 28, textAlign: 'center' }}>
        <div style={{ fontSize: 40, marginBottom: 8 }}>⚠️</div>
        <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Exam could not open</h2>
        <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>{loadError}</p>
        <div className="flex justify-between items-center gap-3">
          <Link to="/student/exams" className="btn btn-ghost btn-sm">Back to exams</Link>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setLoadAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      </div>
    </div>
  );
  if (passwordRequired) return (
    <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
      <div className="glass card" style={{ maxWidth: 460, width: '100%', padding: 28 }}>
        <div style={{ fontSize: 40, marginBottom: 8 }}>🔐</div>
        <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Enter Exam Password</h2>
        <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
          This exam is protected. Your exam center gave you the password — without it the paper will not open.
        </p>
        <form onSubmit={handleStart} noValidate>
          <input
            type="password"
            className="form-control"
            placeholder="Exam password"
            value={entryPassword}
            onChange={(e) => { setEntryPassword(e.target.value); setPasswordError(''); }}
            autoFocus
          />
          {passwordError && (
            <div style={{ color: 'var(--danger)', fontSize: 13, marginTop: 10 }}>{passwordError}</div>
          )}
          <div className="flex justify-between items-center gap-3" style={{ marginTop: 18 }}>
            <Link to="/student/exams" className="btn btn-ghost btn-sm">Back to exams</Link>
            <button type="submit" className="btn btn-primary btn-sm" disabled={starting}>
              {starting ? 'Starting…' : 'Start Exam'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
  if (!data) return <div className="page"><div className="empty">Failed to load exam session.</div></div>;

  const proctorOn = data.exam?.proctorEnabled !== false;
  const requireExtension = data.exam?.requireProctorExtension === true;
  const cameraRequired = proctorOn && isExamShell;
  const cameraReasonMessage = cameraCheck.reason === 'NotFoundError'
    || cameraCheck.reason === 'DevicesNotFoundError'
    ? 'No camera was found on this computer. Connect a working camera and try again.'
    : cameraCheck.reason === 'NotAllowedError'
      || cameraCheck.reason === 'SecurityError'
      ? 'Camera access is blocked. In Windows Settings, allow desktop apps to use the camera, then try again.'
      : cameraCheck.reason === 'NotReadableError'
        || cameraCheck.reason === 'TrackStartError'
        ? 'The camera is busy or could not be started. Close other camera apps and try again.'
        : cameraCheck.reason === 'timeout' || cameraCheck.reason === 'camera-page-failed'
          ? 'The camera did not start in time. Check that it is connected and not blocked by Windows privacy settings.'
          : 'A working camera is required for this proctored exam. Connect or enable the camera, then try again.';

  // A proctored desktop exam cannot open without a camera. Show the check while
  // it runs and keep the paper closed on failure so the sitting is never
  // silently unmonitored.
  if (cameraRequired && (cameraCheck.state === 'idle' || cameraCheck.state === 'checking')) {
    return (
      <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
        <div className="glass card" style={{ maxWidth: 480, width: '100%', padding: 28, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>📷</div>
          <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Checking camera</h2>
          <p className="text-muted" style={{ fontSize: 13 }}>
            This proctored exam needs a working camera. Checking that it is available…
          </p>
        </div>
      </div>
    );
  }
  if (cameraRequired && cameraCheck.state !== 'ok') {
    return (
      <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
        <div className="glass card" style={{ maxWidth: 520, width: '100%', padding: 28, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>📷</div>
          <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Camera required</h2>
          <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
            {cameraReasonMessage}
          </p>
          <div className="flex justify-between items-center gap-3">
            <Link to="/student/exams" className="btn btn-ghost btn-sm">Back to exams</Link>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setCameraAttempt((value) => value + 1)}
            >
              Check camera again
            </button>
          </div>
        </div>
      </div>
    );
  }

  // A required extension that never checked in blocks the paper. Optional until
  // an exam demands it, so a school without the extension is never locked out.
  if (proctorOn && requireExtension && extensionState !== 'present') {
    return (
      <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
        <div className="glass card" style={{ maxWidth: 480, width: '100%', padding: 28, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>🧩</div>
          <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Proctoring Extension Required</h2>
          {extensionState === 'checking' ? (
            <p className="text-muted" style={{ fontSize: 13 }}>Checking for the proctoring extension…</p>
          ) : (
            <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
              This exam requires the school&apos;s proctoring extension. Ask your invigilator to enable it, then reload this page.
            </p>
          )}
          <div style={{ marginTop: 18 }}>
            <Link to="/student/exams" className="btn btn-ghost btn-sm">Back to exams</Link>
          </div>
        </div>
      </div>
    );
  }

  // Monitoring notice the student must acknowledge before the paper opens.
  if (proctorOn && !data.session?.monitoringConsentAt && !monitoringAck) {
    return (
      <div className="page fade-in" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
        <div className="glass card" style={{ maxWidth: 520, width: '100%', padding: 28 }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>🛡️</div>
          <h2 style={{ fontFamily: 'IBM Plex Sans', fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Proctored Exam</h2>
          <p className="text-muted" style={{ fontSize: 13, marginBottom: 14 }}>
            This exam is monitored. Your activity — switching tabs or windows, opening other pages,
            copying or pasting, blocked shortcuts and going idle — is recorded and reported to your invigilator.
            A working camera is required before the paper opens in the Exam Center app. It is checked for
            phones being used to photograph the paper, and a still image of a detected phone is attached to
            your exam record. If the camera is covered, blocked, frozen or switched off during the exam, that
            is also reported to the invigilator.
          </p>
          <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
            Nothing is decided automatically from this record; your invigilator reviews it. By starting you
            acknowledge this monitoring.
          </p>
          <div className="flex justify-between items-center gap-3">
            <Link to="/student/exams" className="btn btn-ghost btn-sm">Back to exams</Link>
            <button className="btn btn-primary btn-sm" onClick={acknowledgeMonitoring}>I understand — start</button>
          </div>
        </div>
      </div>
    );
  }

  const { exam, questions } = data;
  const answeredCount = Object.keys(answers).length;
  const totalQ = questions?.length || 0;
  const mins = Math.floor(remaining / 60);
  const secs = remaining % 60;
  const timePulse = remaining <= 300;

  return (
    <div className="page" style={{ position: 'relative', minHeight: '100vh' }}>
      {cameraWarning && (
        <div
          role="alert"
          style={{
            position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)',
            zIndex: 10000, width: 'min(640px, calc(100% - 32px))',
            background: 'rgba(220, 38, 38, .96)', color: '#fff',
            border: '1px solid rgba(255,255,255,.35)', borderRadius: 12,
            padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 14,
            boxShadow: '0 12px 32px rgba(0,0,0,.4)'
          }}
        >
          <div style={{ flex: 1, fontSize: 13, lineHeight: 1.45 }}>
            <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 2 }}>
              Camera warning — fix your camera
            </div>
            <div>
              {cameraWarning.detail} Make sure the lens is uncovered, the camera is connected,
              and there is enough light. This has been reported to your invigilator.
            </div>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            style={{ borderColor: '#fff', color: '#fff', flexShrink: 0 }}
            onClick={() => setCameraWarning(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      {showViolation && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(239,68,68,.92)', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', color: '#fff', padding: 24, textAlign: 'center'
        }}>
          <div style={{ fontSize: 44, fontWeight: 800, marginBottom: 12 }}>ACTIVITY RECORDED</div>
          {violationDetail && (
            <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8, maxWidth: 640 }}>
              {violationDetail}
            </div>
          )}
          <div style={{ fontSize: 18, marginBottom: 8 }}>
            This has been reported to your invigilator.
          </div>
          <div style={{ fontSize: 14, opacity: .9, marginBottom: 20 }}>
            Recorded events this session: {violationCount}
          </div>
          <button className="btn btn-outline" style={{ borderColor: '#fff', color: '#fff' }} onClick={() => setShowViolation(false)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="glass" style={{
        position: 'sticky', top: 0, zIndex: 100, padding: '14px 20px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        marginBottom: 20, flexWrap: 'wrap', gap: 10
      }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>{exam?.title}</div>
          <div className="text-muted" style={{ fontSize: 12 }}>
            Session #{(data.session?._id || '').slice(-6)} — {proctorOn ? 'Proctored' : 'Practice'}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{
            fontFamily: 'monospace', fontSize: 28, fontWeight: 800,
            color: timePulse ? 'var(--danger)' : 'var(--text-main)',
            animation: timePulse ? 'pulse 1s ease-in-out infinite' : 'none',
            minWidth: 90, textAlign: 'center'
          }}>
            {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
          </div>
          <div style={{ fontSize: 11, color: syncStatus === 'syncing' ? 'var(--amber)' : syncStatus === 'synced' ? 'var(--accent)' : 'var(--danger)' }}>
            {syncStatus === 'syncing' ? 'syncing...' : 'server synced'}
          </div>
          {violationCount > 0 && (
            <div style={{ background: 'var(--danger)', borderRadius: 8, padding: '3px 10px', fontSize: 12, fontWeight: 700 }}>
              {violationCount} {violationCount === 1 ? 'Event' : 'Events'}
            </div>
          )}
        </div>
      </div>

      {proctorOn && (
        <div style={{
          background: 'rgba(239,68,68,.1)', border: '1px solid rgba(239,68,68,.3)',
          borderRadius: 10, padding: '10px 16px', marginBottom: 20, fontSize: 13,
          color: 'var(--danger)', fontWeight: 500
        }}>
          Proctoring active. Tab-switching, window changes, copying, paste, blocked shortcuts and prolonged idle
          are recorded and reported to your invigilator — for review, not automatic penalties.
        </div>
      )}

      {data.reference && (
        <section className="glass card" style={{ marginBottom: 20 }}>
          <div className="flex items-center gap-3 mb-3">
            <div style={{ fontSize: 20 }}>📄</div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                {data.reference.title || (data.reference.type === 'constants' ? 'Constants and formulas' : 'Reading passage')}
              </div>
              <div className="text-muted" style={{ fontSize: 12 }}>
                Reference material for this paper
              </div>
            </div>
          </div>
          {data.reference.content && (
            <div style={{
              lineHeight: 1.7, fontSize: 14,
              background: 'rgba(148,163,184,.12)', borderRadius: 8, padding: '12px 16px'
            }}>
              <Markdown>{data.reference.content}</Markdown>
            </div>
          )}
          {data.reference.constants && (
            <div style={{
              marginTop: data.reference.content ? 12 : 0,
              lineHeight: 1.7, fontSize: 14,
              fontFamily: 'monospace', background: 'rgba(148,163,184,.12)',
              borderRadius: 8, padding: '12px 16px'
            }}>
              <Markdown>{data.reference.constants}</Markdown>
            </div>
          )}
        </section>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        {questions?.map((q, idx) => (
          <div key={q.id || idx} className="glass card">
            <div className="flex items-center gap-3 mb-3">
              <div style={{
                width: 36, height: 36, borderRadius: '50%', background: 'linear-gradient(135deg, var(--secondary), var(--primary))',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14, flexShrink: 0
              }}>
                {idx + 1}
              </div>
              <div style={{ fontWeight: 600, fontSize: 15, flex: 1 }}><Markdown inline>{q.questionText}</Markdown></div>
              <span className="tag tag-blue">{q.points} {q.points === 1 ? 'pt' : 'pts'}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(q.options || []).map((opt, oi) => {
                const letter = String.fromCharCode(65 + oi);
                const selected = answers[q.id] === oi;
                return (
                  <label key={oi} style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px',
                    borderRadius: 10, cursor: 'pointer', fontSize: 14,
                    background: selected ? 'rgba(59,130,246,.15)' : 'rgba(255,255,255,.03)',
                    border: `1px solid ${selected ? 'var(--primary)' : 'var(--card-border)'}`,
                    transition: 'all .15s'
                  }}>
                    <input
                      type="radio"
                      name={`q_${q.id}`}
                      checked={selected}
                      onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: oi }))}
                      style={{ display: 'none' }}
                    />
                    <div style={{
                      width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
                      border: `2px solid ${selected ? 'var(--primary)' : 'var(--text-muted)'}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontWeight: 700, fontSize: 13, color: selected ? 'var(--primary)' : 'var(--text-muted)',
                      background: selected ? 'rgba(59,130,246,.1)' : 'transparent'
                    }}>
                      {letter}
                    </div>
                    <span style={{ color: selected ? 'var(--text-main)' : 'var(--text-muted)' }}><Markdown inline>{opt}</Markdown></span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Calculator. Shown only when the exam's creator enabled it, and opened
          only after the server verified this exam's password. */}
      {calculator?.enabled && (
        calculatorOpen ? (
          <ExamCalculator
            sessionId={data.session?._id}
            onLock={() => setCalculatorOpen(false)}
          />
        ) : (
          <CalculatorUnlock
            sessionId={data.session?._id}
            enabled={calculator.enabled}
            lockedOut={calculator.lockedOut}
            attemptsLeft={calculator.attemptsLeft}
            onUnlocked={() => setCalculatorOpen(true)}
          />
        )
      )}

      <div className="glass" style={{
        position: 'fixed', bottom: 20, right: calculator?.enabled ? (calculatorOpen ? 368 : 320) : 20,
        zIndex: 100, padding: '12px 20px',
        borderRadius: 12, display: 'flex', alignItems: 'center', gap: 16,
        transition: 'right .2s'
      }}>
        <div style={{ fontSize: 13 }}>
          <span className="text-muted">Answered: </span>
          <span style={{ fontWeight: 700, color: answeredCount === totalQ ? 'var(--accent)' : 'var(--text-main)' }}>
            {answeredCount}/{totalQ}
          </span>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => handleSubmit(false)}>
          Submit Exam
        </button>
      </div>

      <Modal
        open={confirmSubmitOpen}
        onClose={() => setConfirmSubmitOpen(false)}
        title="Submit exam?"
        maxWidth={440}
        zIndex={10001}
        footer={(
          <>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setConfirmSubmitOpen(false)}
            >
              Keep working
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => { void submitExam(); }}
            >
              Submit exam
            </button>
          </>
        )}
      >
        <p style={{ fontSize: 14, marginBottom: 10 }}>
          Answered: <strong>{answeredCount}/{totalQ}</strong>
          {' · '}
          Unanswered: <strong>{totalQ - answeredCount}</strong>
        </p>
        <p className="text-muted" style={{ fontSize: 13 }}>
          Once submitted you cannot change your answers.
        </p>
      </Modal>

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
      `}</style>
    </div>
  );
}
