import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import api from '../../api';
import Icon from '../../components/Icon';
// The console uses the shared page/panel/button primitives. Import them here
// rather than relying on another layout happening to pull pages.css in first.
import '../pages.css';
import './MealStation.css';

const MEALS = [
  { key: 'breakfast', label: 'Breakfast', icon: 'coffee' },
  { key: 'lunch', label: 'Lunch', icon: 'utensils' },
  { key: 'dinner', label: 'Dinner', icon: 'utensils' }
];

const MEAL_LABEL = Object.fromEntries(MEALS.map((m) => [m.key, m.label]));

const DAYS = [
  { n: 1, label: 'Monday', short: 'Mon' }, { n: 2, label: 'Tuesday', short: 'Tue' },
  { n: 3, label: 'Wednesday', short: 'Wed' }, { n: 4, label: 'Thursday', short: 'Thu' },
  { n: 5, label: 'Friday', short: 'Fri' }, { n: 6, label: 'Saturday', short: 'Sat' },
  { n: 7, label: 'Sunday', short: 'Sun' }
];

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// QR reading with jsQR, which decodes from raw pixels in every browser (unlike
// the native BarcodeDetector, which Chrome only ships on Android/ChromeOS — the
// reason a Windows Chrome station showed the camera but never read a code). The
// camera itself still needs a secure context, so a plain-http:// LAN station
// falls back to typed entry. A photo upload covers devices with no camera.
function decodeCanvas(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
  return code && code.data ? String(code.data).trim() : '';
}

function useBarcodeScanner(videoRef, onDetect) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const onDetectRef = useRef(onDetect);
  useEffect(() => { onDetectRef.current = onDetect; });

  const stop = useCallback(() => {
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
  }, [videoRef]);

  const start = useCallback(async () => {
    setError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('The camera needs a secure (https) connection. Type the code instead.');
      return;
    }
    try {
      // `{ ideal }` (not the bare string) so devices without a rear camera still
      // get *a* camera instead of an OverconstrainedError.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
        audio: false
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error('no video element');
      video.srcObject = stream;
      setActive(true);
      video.play().catch(() => {});

      // Decode from a downscaled canvas off the video feed (~5 scans/second).
      // The loop never stops, so the next student can step straight up. A card
      // that stays in frame fires exactly once — it only re-arms once the
      // frame has been free of it for a beat, so a fresh scan of the same card
      // is a deliberate new read (and the server's repeat window still keeps a
      // double-read from ever being counted twice).
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      let last = 0;
      let lastCode = '';
      let lastSeen = 0;
      const tick = (ts) => {
        if (!streamRef.current) return;
        const v = videoRef.current;
        if (v && v.readyState >= 2 && v.videoWidth && ts - last > 200) {
          last = ts;
          const scale = Math.min(1, 640 / v.videoWidth);
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          try {
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
            if (code && code.data) {
              // Send as-is: card tokens are case-sensitive, so the server does
              // the normalising (not the scanner).
              const value = String(code.data).trim();
              if (value) {
                lastSeen = ts;
                if (value !== lastCode) {
                  lastCode = value;
                  onDetectRef.current(value);
                }
              }
            } else if (lastCode && ts - lastSeen > 800) {
              // The card has left the frame; the same card is welcome back.
              lastCode = '';
            }
          } catch {
            // A frame that cannot be decoded is normal; keep scanning.
          }
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      if (streamRef.current) { streamRef.current.getTracks().forEach((t) => t.stop()); streamRef.current = null; }
      setError(err && err.name === 'NotAllowedError'
        ? 'Camera permission denied. Type the code instead.'
        : 'Could not start the camera. Type the code instead.');
      setActive(false);
    }
  }, [stop, videoRef]);

  // Decode a code from a still image the user picked. Works with no camera at
  // all, and without a secure context, since it never touches getUserMedia.
  const scanImage = useCallback(async (file) => {
    setError('');
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      canvas.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
      const value = decodeCanvas(canvas);
      if (value) onDetectRef.current(value);
      else setError('No QR code found in that image. Try a clearer photo.');
    } catch {
      setError('Could not read that image. Try again or type the code.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }, []);

  useEffect(() => stop, [stop]);

  return { active, error, start, stop, scanImage };
}

// Success/fail sounds via Web Audio — no audio files to ship. `prime` must run
// inside a user gesture (the Open-scanner click) so the browser allows the
// context; the scan results themselves play well after the gesture.
function useChime() {
  const ctxRef = useRef(null);
  const prime = useCallback(() => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!ctxRef.current) ctxRef.current = new AC();
    if (ctxRef.current.state === 'suspended') ctxRef.current.resume().catch(() => {});
  }, []);
  const play = useCallback((kind) => {
    const ctx = ctxRef.current;
    if (!ctx || ctx.state === 'closed') return;
    const now = ctx.currentTime;
    const tone = (freq, at, dur, type, vol) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(vol, now + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + dur + 0.03);
    };
    if (kind === 'ok') {
      tone(880, 0, 0.14, 'sine', 0.3);
      tone(1318.5, 0.14, 0.22, 'sine', 0.3);
    } else {
      tone(220, 0, 0.32, 'square', 0.22);
    }
  }, []);
  return { prime, play };
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const DIET_LABEL = {
  vegetarian: 'Vegetarian', vegan: 'Vegan', halal: 'Halal',
  'no-beef': 'No beef', 'no-pork': 'No pork',
  'gluten-free': 'Gluten free', diabetic: 'Diabetic', other: 'Other'
};

// Roster -> CSV. Built in the browser from the roster already on screen so the
// export always matches the filter the user is looking at.
function rosterToCsv(rows, mealType) {
  const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const head = ['Student ID', 'Name', 'Grade', 'Section', 'Meal', 'Status', 'Served at', 'Recorded by', 'Overrides', 'Diet', 'Allergies', 'Diet note'];
  const lines = [head.map(esc).join(',')];
  for (const r of rows) {
    lines.push([
      r.studentId, r.name, r.grade, r.section,
      MEAL_LABEL[mealType] || '',
      r.served ? 'Served' : 'Not served',
      r.served ? formatTime(r.servedAt) : '',
      r.recordedBy || '',
      r.overrideCount || 0,
      DIET_LABEL[r.diet] || r.diet || '',
      (r.allergies || []).join('; '),
      r.dietNote || ''
    ].map(esc).join(','));
  }
  return lines.join('\n');
}

export default function MealStation() {
  const [view, setView] = useState('serve');
  const [mealType, setMealType] = useState('breakfast');
  const [manual, setManual] = useState('');
  const [status, setStatus] = useState(null);   // { tone, title, student, mealType }
  const [served, setServed] = useState(null);   // the just-served record
  const [duplicate, setDuplicate] = useState(null);
  const [busy, setBusy] = useState(false);
  const [totals, setTotals] = useState({ breakfast: 0, lunch: 0, dinner: 0, students: 0 });
  const [recent, setRecent] = useState([]);
  const [nowServing, setNowServing] = useState(null);   // { currentMeal, currentDay, menu }
  const [flash, setFlash] = useState('');
  const inputRef = useRef(null);
  const videoRef = useRef(null);
  const imageRef = useRef(null);

  // Weekly menu
  const [menu, setMenu] = useState(null);
  const [menuEdits, setMenuEdits] = useState({});   // key -> draft while editing
  const [menuBusy, setMenuBusy] = useState('');

  // Serving windows (configurable meal times)
  const [winDraft, setWinDraft] = useState(null);   // { breakfast:{from,to}, ... }
  const [winBusy, setWinBusy] = useState(false);
  const [winCurrent, setWinCurrent] = useState(null);

  // Roster
  const [rosterDate, setRosterDate] = useState(todayStr());
  const [rosterMeal, setRosterMeal] = useState('breakfast');
  const [rosterGrade, setRosterGrade] = useState('');
  const [rosterStatus, setRosterStatus] = useState('all');
  const [roster, setRoster] = useState(null);
  const [rosterBusy, setRosterBusy] = useState(false);
  const [detail, setDetail] = useState(null);   // row behind the "View detail" button

  const scanner = useBarcodeScanner(videoRef, (code) => serve(code));
  const chime = useChime();

  // Full-screen camera: opening it starts the stream (a user gesture, so the
  // audio context is allowed here too), closing it stops the stream.
  const [scanOpen, setScanOpen] = useState(false);
  const [feedback, setFeedback] = useState(null);   // { tone:'ok'|'bad', title, name, meta }
  const scanFeedbackTimer = useRef(null);

  useEffect(() => {
    if (scanOpen) { chime.prime(); scanner.start(); }
    else scanner.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chime/scanner objects are freshly recreated each render; the stable members are listed above.
  }, [scanOpen, chime.prime, scanner.start, scanner.stop]);

  useEffect(() => () => {
    if (scanFeedbackTimer.current) clearTimeout(scanFeedbackTimer.current);
  }, []);

  // Escape closes whichever overlay is open, matching the other modal surfaces.
  useEffect(() => {
    if (!detail && !scanOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (detail) setDetail(null);
      else if (scanOpen) setScanOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detail, scanOpen]);

  const showFeedback = useCallback((fb, dur = 1400) => {
    setFeedback(fb);
    if (scanFeedbackTimer.current) clearTimeout(scanFeedbackTimer.current);
    scanFeedbackTimer.current = setTimeout(() => setFeedback(null), dur);
  }, []);

  const flashTimer = useRef(null);
  const notify = useCallback((text) => {
    setFlash(text);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(''), 3500);
  }, []);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const loadTotals = useCallback(async () => {
    try {
      const res = await api.get('/meals/today');
      setTotals({
        breakfast: res.data.totals.breakfast || 0,
        lunch: res.data.totals.lunch || 0,
        dinner: res.data.totals.dinner || 0,
        students: res.data.students || 0
      });
      setRecent(res.data.recent || []);
      setNowServing({
        currentMeal: res.data.currentMeal || null,
        currentDay: res.data.dayOfWeek || 1,
        menu: res.data.menu || null
      });
    } catch {
      // A failed count must never block serving.
    }
  }, []);

  const loadMenu = useCallback(async () => {
    try {
      const res = await api.get('/meals/menu');
      setMenu(res.data);
    } catch (e) {
      notify(e.response?.data?.error || 'Could not load the menu.');
    }
  }, []);

  const loadRoster = useCallback(async () => {
    setRosterBusy(true);
    try {
      const q = new URLSearchParams({ date: rosterDate, mealType: rosterMeal });
      if (rosterGrade) q.set('grade', rosterGrade);
      const res = await api.get(`/meals/roster?${q.toString()}`);
      setRoster(res.data);
    } catch (e) {
      setRoster(null);
      notify(e.response?.data?.error || 'Could not load the roster.');
    } finally {
      setRosterBusy(false);
    }
  }, [rosterDate, rosterMeal, rosterGrade]);

  const loadWindows = useCallback(async () => {
    try {
      const res = await api.get('/meals/settings');
      setWinDraft(res.data.windows);
      setWinCurrent(res.data.currentMeal || null);
    } catch (e) {
      notify(e.response?.data?.error || 'Could not load serving times.');
    }
  }, [notify]);

  const saveWindows = async () => {
    setWinBusy(true);
    try {
      const res = await api.put('/meals/settings', { windows: winDraft });
      setWinDraft(res.data.windows);
      setWinCurrent(res.data.currentMeal || null);
      notify('Serving times saved.');
      loadTotals();
    } catch (e) {
      notify(e.response?.data?.error || 'Could not save serving times.');
    } finally {
      setWinBusy(false);
    }
  };

  const patchWindow = (meal, patch) => {
    setWinDraft((w) => ({ ...w, [meal]: { ...(w ? w[meal] : null), ...patch } }));
  };

  useEffect(() => { loadTotals(); }, [loadTotals]);
  useEffect(() => { if (view === 'menu') loadMenu(); }, [view, loadMenu]);
  useEffect(() => { if (view === 'roster') loadRoster(); }, [view, loadRoster]);
  useEffect(() => { if (view === 'times') loadWindows(); }, [view, loadWindows]);

  const serve = useCallback(async (rawCode, override = false) => {
    const code = String(rawCode || '').trim();
    if (!code || busy) return;

    setBusy(true);
    setDuplicate(null);
    try {
      const res = await api.post('/meals/scan', { code, mealType, override });
      setServed(res.data);
      setStatus({ tone: 'ok', title: override ? 'Served again (override)' : 'Served' });
      showFeedback({
        tone: 'ok',
        title: 'Allowed',
        name: res.data.student?.name,
        meta: res.data.student ? `${res.data.student.studentId} · ${MEAL_LABEL[res.data.mealType] || mealType}` : ''
      }, 1500);
      chime.play('ok');
      loadTotals();
    } catch (err) {
      const data = err.response?.data;
      if (err.response?.status === 409 && data?.alreadyServed) {
        setDuplicate(data);
        setStatus({ tone: 'warn', title: 'Already served' });
        setServed(null);
        showFeedback({
          tone: 'bad',
          title: 'Already served',
          name: data.student?.name,
          meta: data.student ? `${data.student.studentId} · ${MEAL_LABEL[data.mealType] || mealType}` : ''
        }, 1600);
        chime.play('bad');
      } else {
        const message = data?.error || 'Could not record that meal.';
        setStatus({ tone: 'bad', title: message });
        setServed(null);
        if (navigator.vibrate) navigator.vibrate(120);
        showFeedback({ tone: 'bad', title: message, name: '', meta: '' }, 1600);
        chime.play('bad');
      }
    } finally {
      setBusy(false);
      setManual('');
      // Keep focus on the input so the next card can be typed straight away.
      if (inputRef.current) inputRef.current.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the chime object is freshly recreated each render; its stable play() is the actual dependency.
  }, [busy, mealType, loadTotals, showFeedback, chime.play]);

  const active = status ? (served?.student || duplicate?.student) : null;

  // ---- Weekly menu ----

  const slotKey = (day, meal) => `${day}:${meal}`;

  const editFor = (day, meal) => {
    const k = slotKey(day, meal);
    if (menuEdits[k]) return menuEdits[k];
    const s = (menu?.slots || []).find((x) => x.dayOfWeek === day && x.mealType === meal);
    return {
      text: (s?.items || []).join(', '),
      servingsTarget: s?.servingsTarget || 0,
      servedFrom: s?.servedFrom || '',
      servedUntil: s?.servedUntil || '',
      note: s?.note || ''
    };
  };

  const patchEdit = (day, meal, patch) => {
    const k = slotKey(day, meal);
    setMenuEdits(prev => ({ ...prev, [k]: { ...editFor(day, meal), ...prev[k], ...patch } }));
  };

  const dirtyCount = Object.keys(menuEdits).length;

  // One Save for the whole grid: commit every slot the planner actually touched.
  // Existing portions/times/notes ride along untouched so the grid only ever
  // changes the menu text.
  const saveAll = async () => {
    const keys = Object.keys(menuEdits);
    if (!keys.length) return;
    setMenuBusy('all');
    try {
      for (const k of keys) {
        const [dayStr, mealType] = k.split(':');
        const day = Number(dayStr);
        const e = editFor(day, mealType);
        await api.put('/meals/menu', {
          dayOfWeek: day,
          mealType,
          items: e.text.split(',').map((s) => s.trim()).filter(Boolean),
          servingsTarget: Number(e.servingsTarget) || 0,
          servedFrom: (e.servedFrom || '').trim(),
          servedUntil: (e.servedUntil || '').trim(),
          note: (e.note || '').trim()
        });
      }
      setMenuEdits({});
      notify('Menu saved.');
      await Promise.all([loadMenu(), loadTotals()]);
    } catch (err) {
      notify(err.response?.data?.error || 'Could not save the menu.');
    } finally {
      setMenuBusy('');
    }
  };

  // ---- Roster ----

  const visibleRows = useMemo(() => {
    if (!roster?.rows) return [];
    if (rosterStatus === 'served') return roster.rows.filter((r) => r.served);
    if (rosterStatus === 'missed') return roster.rows.filter((r) => !r.served);
    return roster.rows;
  }, [roster, rosterStatus]);

  const exportCsv = () => {
    const csv = rosterToCsv(visibleRows, rosterMeal);
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meal-roster-${rosterDate}-${rosterMeal}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Meal Station</h1>
          <p className="text-muted">Scan a card to serve a meal, plan the week, and check who ate.</p>
        </div>
      </div>

      <div className="ms-tabs" role="group" aria-label="Meal station views">
        {[
          { key: 'serve', label: 'Serve', icon: 'utensils' },
          { key: 'menu', label: 'Weekly Menu', icon: 'calendar' },
          { key: 'times', label: 'Serving Times', icon: 'clock' },
          { key: 'roster', label: 'Roster', icon: 'users' }
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            className={`ms-tab ${view === t.key ? 'active' : ''}`}
            aria-pressed={view === t.key}
            onClick={() => setView(t.key)}
          >
            <Icon name={t.icon} size={16} /> {t.label}
          </button>
        ))}
      </div>

      {/* Scanner results are visual full-screen flashes; this keeps screen
          readers in step with the same "Allowed" / "Already served" message. */}
      <div className="ms-sr-only" role="status" aria-live="assertive">
        {feedback ? `${feedback.title}${feedback.name ? `: ${feedback.name}` : ''}` : ''}
      </div>

      {view === 'serve' && (
        <div className="ms-view" role="region" aria-label="Serve meals">
      <div className="ms-meals" role="group" aria-label="Meal being served">
        {MEALS.map((m) => (
          <button
            key={m.key}
            type="button"
            className={`ms-meal ${mealType === m.key ? 'active' : ''}`}
            aria-pressed={mealType === m.key}
            onClick={() => setMealType(m.key)}
          >
            <Icon name={m.icon} size={18} />
            <span>{m.label}</span>
            <strong>{totals[m.key]}</strong>
          </button>
        ))}
        <div className="ms-total">
          <span>Served today</span>
          <strong>{totals.breakfast + totals.lunch + totals.dinner}</strong>
          <small>of {totals.students} students</small>
        </div>
      </div>

      {flash && <div className="alert alert-info" role="status">{flash}</div>}

      {/* What the kitchen planned for the meal happening right now. */}
      {nowServing?.currentMeal && (
        <div className={`ms-now ${mealType === nowServing.currentMeal ? 'is-current' : ''}`}>
          <div className="ms-now-head">
            <strong>
              Now serving: {MEAL_LABEL[nowServing.currentMeal]}
              {nowServing.currentDay && ` · ${DAYS[nowServing.currentDay - 1].label}`}
            </strong>
            {mealType !== nowServing.currentMeal && (
              <button className="btn btn-outline btn-sm" onClick={() => setMealType(nowServing.currentMeal)}>
                Switch to {MEAL_LABEL[nowServing.currentMeal]}
              </button>
            )}
          </div>
          {nowServing.menu?.items?.length ? (
            <p className="ms-now-items">{nowServing.menu.items.join(' · ')}</p>
          ) : (
            <p className="ms-now-empty">
              No menu planned for this meal today.{' '}
              <button className="btn btn-outline btn-sm" onClick={() => setView('menu')}>Plan it</button>
            </p>
          )}
          {nowServing.menu?.servedFrom && (
            <small className="ms-now-time">
              {nowServing.menu.servedFrom}{nowServing.menu.servedUntil ? `–${nowServing.menu.servedUntil}` : ''}
            </small>
          )}
        </div>
      )}

      <div className="ms-grid">
        <div className="panel ms-scan">
          <div className="ms-camera ms-camera-cta">
            <Icon name="camera" size={26} />
            <p>Open the full-screen scanner; a card in view reads out loud — green "Allowed" or red "Already served".</p>
            <div className="ms-camera-actions">
              <button className="btn btn-primary btn-sm" onClick={() => setScanOpen(true)}>
                <Icon name="camera" /> Open scanner
              </button>
              <button className="btn btn-outline btn-sm" onClick={() => imageRef.current && imageRef.current.click()}>
                <Icon name="file" size={14} /> Scan a photo
              </button>
            </div>
            <input
              ref={imageRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) scanner.scanImage(f); }}
            />
          </div>

          {scanner.error && <p className="ms-hint">{scanner.error}</p>}

          <form
            className="ms-manual"
            onSubmit={(e) => { e.preventDefault(); serve(manual); }}
          >
            <label htmlFor="ms-code">
              Or type the code / student ID
            </label>
            <div className="ms-manual-row">
              <input
                id="ms-code"
                ref={inputRef}
                value={manual}
                onChange={(e) => setManual(e.target.value.toUpperCase())}
                placeholder="e.g. ABCD2345EF"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
              <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !manual.trim()}>
                {busy ? '…' : `Serve ${MEAL_LABEL[mealType]}`}
              </button>
            </div>
          </form>
        </div>

        <div className="panel ms-result">
          {!status && (
            <div className="ms-idle">
              <Icon name="utensils" size={30} />
              <p>Waiting for a card…</p>
            </div>
          )}

          {status && (
            <div className={`ms-banner ${status.tone}`} role="status">
              <Icon name={status.tone === 'ok' ? 'checkCircle' : 'alert'} />
              <strong>{status.title}</strong>
            </div>
          )}

          {active && (
            <div className="ms-student">
              {active.photo ? (
                <img src={active.photo} alt="" className="ms-photo" />
              ) : (
                <div className="ms-photo ms-photo-empty">
                  {(active.firstName?.[0] || '?')}{(active.lastName?.[0] || '')}
                </div>
              )}
              <div>
                <h3>{active.name}</h3>
                <p className="text-muted">
                  Grade {active.grade}{active.section ? ` · ${active.section}` : ''} · {active.studentId}
                </p>
                <div className="ms-ticks">
                  {MEALS.map((m) => {
                    const had = duplicate?.meals?.[m.key] || served?.meals?.[m.key];
                    const justNow = (served?.mealType === m.key || duplicate?.mealType === m.key);
                    return (
                      <span key={m.key} className={`ms-tick ${had ? 'on' : ''} ${justNow ? 'now' : ''}`}>
                        {m.label}
                      </span>
                    );
                  })}
                </div>
                {duplicate && (
                  <p className="ms-dup">
                    Served at {formatTime(duplicate.servedAt)}.
                  </p>
                )}
                {active.isSuspended && (
                  <p className="ms-flag">
                    <Icon name="alert" size={13} /> This student is suspended ({active.suspensionReason || 'no reason given'}).
                  </p>
                )}
                {/* Kitchen flags. A tray must not be handed over without reading this. */}
                {(active.allergies?.length > 0 || (active.diet && active.diet !== 'regular') || active.dietNote) && (
                  <p className="ms-diet">
                    <Icon name="alert" size={13} />
                    <span>
                      {active.allergies?.length > 0 && <strong>Allergy: {active.allergies.join(', ')}</strong>}
                      {active.diet && active.diet !== 'regular' && <em>{DIET_LABEL[active.diet] || active.diet}</em>}
                      {active.dietNote && <span className="ms-diet-note">{active.dietNote}</span>}
                    </span>
                  </p>
                )}
              </div>
            </div>
          )}

          {duplicate && (
            <div className="ms-override">
              <button
                className="btn btn-danger btn-sm"
                onClick={() => serve(duplicate.student.cardCode || duplicate.student.studentId, true)}
                disabled={busy}
              >
                Serve anyway
              </button>
              <span className="text-muted">Only if they did not actually get a meal.</span>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">Recent servings</div>
        {recent.length === 0 ? (
          <p className="text-muted" style={{ fontSize: 13 }}>Nothing served yet today.</p>
        ) : (
          <div className="ms-recent">
            {recent.map((r, i) => (
              <span key={`${r.studentId}-${r.mealType}-${i}`} className="ms-recent-item">
                <strong>{r.studentId}</strong>
                <small>{MEAL_LABEL[r.mealType]} · {formatTime(r.servedAt)}</small>
                {r.overridden && <em>override</em>}
              </span>
            ))}
          </div>
        )}
      </div>
        </div>
      )}

      {view === 'menu' && (
        <div className="panel" role="region" aria-label="Weekly menu">
          <div className="panel-title">
            Weekly menu
            <span className="ms-panel-hint text-muted"> A day per row, a meal per column. Type what's on for each meal, then save the day. Serving times live on the Serving Times tab.</span>
          </div>

          {!menu ? (
            <p className="text-muted" style={{ fontSize: 13 }}>Loading the menu…</p>
          ) : (
            <div className="ms-menu-grid-wrap">
            <div className="ms-menu-grid">
              <div className="ms-menu-row head">
                <div className="ms-menu-dcell"><span className="ms-menu-dayname">Day</span></div>
                {MEALS.map((m) => (
                  <div key={m.key} className={`ms-menu-hcell ${m.key}`}>
                    <Icon name={m.icon} size={15} /> {m.label}
                  </div>
                ))}
              </div>

              {DAYS.map((d) => {
                const isToday = menu.currentDay === d.n;
                return (
                  <div className={`ms-menu-row ${isToday ? 'today' : ''}`} key={d.n}>
                    <div className="ms-menu-dcell">
                      <span className="ms-menu-dayname">{d.label}</span>
                      {isToday && <span className="ms-pill">today</span>}
                    </div>
                    {MEALS.map((m) => {
                      const e = editFor(d.n, m.key);
                      const k = slotKey(d.n, m.key);
                      const isNow = isToday && menu.currentMeal === m.key;
                      const dirty = !!menuEdits[k];
                      return (
                        <div key={k} className={`ms-menu-cell ${m.key} ${isNow ? 'now' : ''} ${dirty ? 'dirty' : ''}`}>
                          <input
                            className="ms-menu-cellinput"
                            placeholder={`${m.label}…`}
                            value={e.text}
                            onChange={(ev) => patchEdit(d.n, m.key, { text: ev.target.value })}
                          />
                          {isNow && <span className="ms-cell-now">serving now</span>}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            </div>
          )}

          {menu && (
            <div className="ms-menu-savebar">
              <span className="text-muted" style={{ fontSize: 12.5 }}>
                {dirtyCount > 0 ? `${dirtyCount} change${dirtyCount === 1 ? '' : 's'} not saved yet` : 'All changes saved'}
              </span>
              <button className="btn btn-primary" onClick={saveAll} disabled={menuBusy === 'all' || dirtyCount === 0}>
                {menuBusy === 'all' ? 'Saving…' : 'Save menu'}
              </button>
            </div>
          )}
        </div>
      )}

      {view === 'times' && (
        <div className="panel" role="region" aria-label="Serving times">
          <div className="panel-title">
            Serving times
            <span className="ms-panel-hint text-muted"> When each meal is served. The station uses these to pick the meal it is in right now.</span>
          </div>

          {!winDraft ? (
            <div className="spinner" />
          ) : (
            <div className="ms-windows">
              {MEALS.map((m) => {
                const w = winDraft[m.key] || { from: '', to: '' };
                const isNow = winCurrent === m.key;
                return (
                  <div key={m.key} className={`ms-window ${isNow ? 'now' : ''}`}>
                    <div className="ms-window-name">
                      <Icon name={m.icon} size={16} /> {m.label}
                      {isNow && <span className="tag tag-green">Serving now</span>}
                    </div>
                    <div className="ms-window-times">
                      <label>
                        From
                        <input
                          type="time"
                          value={w.from || ''}
                          onChange={(e) => patchWindow(m.key, { from: e.target.value })}
                        />
                      </label>
                      <label>
                        Until
                        <input
                          type="time"
                          value={w.to || ''}
                          onChange={(e) => patchWindow(m.key, { to: e.target.value })}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
              <div className="ms-window-actions">
                <button className="btn btn-primary" onClick={saveWindows} disabled={winBusy}>
                  {winBusy ? 'Saving…' : 'Save serving times'}
                </button>
                <button className="btn btn-ghost" onClick={loadWindows} disabled={winBusy}>Reset</button>
              </div>
              <p className="ms-hint">
                A window that ends before it starts (for example 22:00 to 01:00) is treated as crossing midnight.
              </p>
            </div>
          )}
        </div>
      )}

      {view === 'roster' && (
        <div className="panel" role="region" aria-label="Meal roster">
          <div className="panel-title">
            Who ate
            <span className="ms-panel-hint text-muted"> Everyone on roll for the chosen meal, with who was served and who was not.</span>
          </div>

          <div className="ms-filters">
            <label>
              Date
              <input type="date" value={rosterDate} onChange={(e) => setRosterDate(e.target.value)} />
            </label>
            <label>
              Meal
              <select value={rosterMeal} onChange={(e) => setRosterMeal(e.target.value)}>
                {MEALS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
            </label>
            <label>
              Grade
              <select value={rosterGrade} onChange={(e) => setRosterGrade(e.target.value)}>
                <option value="">All grades</option>
                {[...new Set((roster?.rows || []).map((r) => r.grade))].sort((a, b) => a - b).map((g) => (
                  <option key={g} value={g}>Grade {g}</option>
                ))}
              </select>
            </label>
            <label>
              Show
              <select value={rosterStatus} onChange={(e) => setRosterStatus(e.target.value)}>
                <option value="all">Everyone</option>
                <option value="served">Served only</option>
                <option value="missed">Not served only</option>
              </select>
            </label>
            <button className="btn btn-outline btn-sm" onClick={exportCsv} disabled={!visibleRows.length}>
              <Icon name="download" size={14} /> Export CSV
            </button>
          </div>

          {rosterBusy && <p className="text-muted" style={{ fontSize: 13 }}>Loading…</p>}

          {roster && !rosterBusy && (
            <>
              <div className="ms-stats">
                <div className="ms-stat"><span>On roll</span><strong>{roster.totals.students}</strong></div>
                <div className="ms-stat ok"><span>Served</span><strong>{roster.totals.served}</strong></div>
                <div className="ms-stat bad"><span>Not served</span><strong>{roster.totals.missed}</strong></div>
                <div className="ms-stat"><span>Planned</span><strong>{roster.totals.expected}</strong></div>
                <div className="ms-stat"><span>Dietary</span><strong>{roster.totals.dietFlags}</strong></div>
                <div className="ms-stat"><span>Overrides</span><strong>{roster.totals.overrides}</strong></div>
              </div>

              {roster.menu?.items?.length > 0 && (
                <p className="ms-roster-menu">
                  Planned: <strong>{roster.menu.items.join(' · ')}</strong>
                </p>
              )}

              <div className="ms-roster">
                <div className="ms-roster-head">
                  <span>Student</span><span>Meal</span><span>Status</span><span></span>
                </div>
                {visibleRows.length === 0 ? (
                  <p className="text-muted" style={{ fontSize: 13, padding: '12px 0' }}>Nobody matches this filter.</p>
                ) : (
                  visibleRows.map((r) => (
                    <div className={`ms-roster-row ${r.served ? 'served' : 'missed'}`} key={r.studentId}>
                      <div className="ms-roster-who">
                        {r.photo
                          ? <img src={r.photo} alt="" className="ms-photo" />
                          : <div className="ms-photo ms-photo-empty">{(r.firstName?.[0] || '?')}{(r.lastName?.[0] || '')}</div>}
                        <div>
                          <strong>{r.name}</strong>
                          <small className="text-muted">
                            {r.studentId} · Grade {r.grade}{r.section ? ` ${r.section}` : ''}
                            {r.dietFlag && <em className="ms-dietflag">dietary</em>}
                          </small>
                        </div>
                      </div>
                      <span className="ms-roster-meal">{MEAL_LABEL[rosterMeal]}</span>
                      <span className={`ms-badge ${r.served ? 'ok' : 'bad'}`}>
                        {r.served ? `Served ${formatTime(r.servedAt)}` : 'Not served'}
                        {r.served && r.overrideCount > 0 && ' (override)'}
                      </span>
                      <button className="btn btn-outline btn-sm" onClick={() => setDetail(r)}>
                        View detail
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Detail behind each "View detail" button. */}
      {detail && (
        <div className="modal-overlay ms-modal" onClick={() => setDetail(null)}>
          <div
            className="panel ms-modal-body"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ms-detail-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ms-modal-head">
              <h3 id="ms-detail-title">{detail.name}</h3>
              <button className="btn btn-outline btn-sm" onClick={() => setDetail(null)} aria-label="Close student detail">Close</button>
            </div>

            <dl className="ms-detail">
              <div><dt>Student ID</dt><dd>{detail.studentId}</dd></div>
              <div><dt>Class</dt><dd>Grade {detail.grade}{detail.section ? ` · ${detail.section}` : ''}</dd></div>
              <div><dt>Date</dt><dd>{rosterDate} ({DAYS[(roster?.dayOfWeek || 1) - 1]?.label})</dd></div>
              <div><dt>Meal</dt><dd>{MEAL_LABEL[rosterMeal]}</dd></div>
              <div>
                <dt>Status</dt>
                <dd>{detail.served ? `Served at ${formatTime(detail.servedAt)}` : 'Not served'}</dd>
              </div>
              <div><dt>Recorded by</dt><dd>{detail.served ? (detail.recordedBy || 'unknown') : '—'}</dd></div>
              <div><dt>Overrides</dt><dd>{detail.served ? detail.overrideCount : '—'}</dd></div>
              <div><dt>Standing</dt><dd>{detail.isSuspended ? 'Suspended' : 'Active'}</dd></div>
              <div><dt>Diet</dt><dd>{DIET_LABEL[detail.diet] || detail.diet || 'Regular'}</dd></div>
              <div>
                <dt>Allergies</dt>
                <dd>{detail.allergies?.length ? detail.allergies.join(', ') : 'None recorded'}</dd>
              </div>
              {detail.dietNote && (
                <div><dt>Diet note</dt><dd>{detail.dietNote}</dd></div>
              )}
              {roster?.menu?.items?.length > 0 && (
                <div><dt>Planned menu</dt><dd>{roster.menu.items.join(' · ')}</dd></div>
              )}
            </dl>

            {!detail.served && (
              <div className="ms-override">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={async () => {
                    try {
                      await api.post('/meals/scan', {
                        code: detail.studentId,
                        mealType: rosterMeal
                      });
                      notify(`Served ${MEAL_LABEL[rosterMeal]} to ${detail.name}.`);
                      setDetail(null);
                      loadRoster();
                      loadTotals();
                    } catch (e) {
                      notify(e.response?.data?.error || 'Could not record that meal.');
                    }
                  }}
                >
                  Serve {MEAL_LABEL[rosterMeal]} now
                </button>
                <span className="text-muted">Records it against the roster and refreshes the count.</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full-screen camera: the station display. The video element lives only
          here, so the camera starts fresh each time the scanner opens. */}
      {scanOpen && (
        <div
          className="ms-scan-full"
          role="dialog"
          aria-modal="true"
          aria-label={`Card scanner — serving ${MEAL_LABEL[mealType]}`}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="ms-scan-video"
            aria-label="Camera preview for scanning student cards"
          />

          <div className="ms-scan-frame">
            <span className="ms-scan-frame-hint">Hold the card in the frame</span>
            <i className="ms-corner tl" /><i className="ms-corner tr" />
            <i className="ms-corner bl" /><i className="ms-corner br" />
          </div>

          <div className="ms-scan-top">
            <span className="ms-scan-meal">
              <Icon name={MEALS.find((m) => m.key === mealType)?.icon} size={14} /> {MEAL_LABEL[mealType]}
            </span>
            <button className="btn btn-light btn-sm ms-scan-close" onClick={() => setScanOpen(false)} aria-label="Close scanner">
              <Icon name="x" /> Close
            </button>
          </div>

          <div className="ms-scan-meals">
            {MEALS.map((m) => (
              <button
                key={m.key}
                type="button"
                className={`ms-meal ${mealType === m.key ? 'active' : ''}`}
                aria-pressed={mealType === m.key}
                onClick={() => setMealType(m.key)}
              >
                <Icon name={m.icon} size={15} />
                <span>{m.label}</span>
                <strong>{totals[m.key]}</strong>
              </button>
            ))}
          </div>

          {scanner.error && (
            <div className="ms-scan-msg">
              <Icon name="alert" size={34} />
              <p>{scanner.error}</p>
              <div className="flex gap-2">
                <button className="btn btn-light btn-sm" onClick={scanner.start}>
                  <Icon name="refresh" size={14} /> Try again
                </button>
                <button className="btn btn-outline btn-sm" onClick={() => setScanOpen(false)}>
                  Type a code instead
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <div className={`ms-scan-flash ${feedback.tone}`}>
              <Icon name={feedback.tone === 'ok' ? 'checkCircle' : 'alertCircle'} size={92} />
              <h2>{feedback.title}</h2>
              {feedback.name && (
                <p>{feedback.name}{feedback.meta ? <em> · {feedback.meta}</em> : null}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}