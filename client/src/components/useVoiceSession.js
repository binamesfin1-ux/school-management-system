import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createSpeechRecognizer,
  createTTS,
  createMicMeter,
  detectStt,
  detectTts,
  listAudioDevices,
  sttErrorMessage,
  spokenSummary,
  spokenSummaryMax
} from './voiceSpeech';

// BnexusAI voice-mode state machine. The recognizer and synthesizer run here,
// but the recognised transcript is handed to the host (BnexusChat) via
// `onSubmit` so it goes through the exact same authenticated /bnexus backend as
// typed questions — one assistant, one conversation, one permission system.
//
// States: idle → listening → processing → speaking → ready → (idle …)
//         any state → error (recognizer, network, backend or TTS failures).
const VOICE_GREETING = 'Welcome! I’m BnexusAI. What would you like to know?';

export default function useVoiceSession({ onSubmit }) {
  const [state, setState] = useState('idle');
  const [error, setError] = useState(null);
  const [interim, setInterim] = useState('');
  const [captured, setCaptured] = useState('');
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [speechEnabled, setSpeechEnabled] = useState(true);
  const [continuous, setContinuous] = useState(false);
  const [lang, setLang] = useState('en');
  const [voices, setVoices] = useState([]);
  const [voiceURI, setVoiceURI] = useState('');
  const [summaryOnly, setSummaryOnly] = useState(false);
  const [devices, setDevices] = useState([]);
  const [micDeviceId, setMicDeviceId] = useState(() => {
    try { return localStorage.getItem('bnexus_voice_mic') || ''; } catch { return ''; }
  });
  // Spoken welcome shown when voice mode first opens.
  const [intro, setIntro] = useState('');

  const sttSupported = detectStt();
  const ttsSupported = detectTts();

  const stateRef = useRef('idle');
  const setBoth = useCallback((s) => { stateRef.current = s; setState(s); }, []);

  const recRef = useRef(null);
  const ttsRef = useRef(null);
  const meterRef = useRef(null);
  const speakWatchRef = useRef(null);

  const onSubRef = useRef(onSubmit);
  onSubRef.current = onSubmit;
  const langRef = useRef('en');
  langRef.current = lang;
  const voiceURIRef = useRef('');
  voiceURIRef.current = voiceURI;
  const continuousRef = useRef(false);
  continuousRef.current = continuous;
  const speechRef = useRef(true);
  speechRef.current = speechEnabled;
  const micDevRef = useRef(micDeviceId);
  micDevRef.current = micDeviceId;

  const pendingRef = useRef('');
  const haveFinalRef = useRef('');
  const manualStopRef = useRef(false);
  const discardingRef = useRef(false);
  const lastReplyRef = useRef('');
  const levelRef = useRef(0);
  const lastShownLevelRef = useRef(0);
  // Set right before we intentionally cancel an utterance (stop/interrupt/
  // teardown). The browser then fires the utterance's trailing `onend`, which we
  // must ignore — the intentional stop already settled the state — otherwise it
  // would override our state and could even re-open the mic after teardown.
  const selfStopRef = useRef(false);
  const introRef = useRef(true);

  const getTTS = () => {
    if (!ttsRef.current) ttsRef.current = createTTS();
    return ttsRef.current;
  };

  const stopMeter = useCallback(() => {
    if (meterRef.current) { meterRef.current.stop(); meterRef.current = null; }
  }, []);

  const startMeter = useCallback(() => {
    if (meterRef.current) return;
    const meter = createMicMeter(micDevRef.current);
    if (!meter) return;
    meter.onLevel = (v) => {
      if (stateRef.current !== 'listening') return;
      levelRef.current = v;
      const shown = lastShownLevelRef.current;
      if (Math.abs(v - shown) > 0.012) { lastShownLevelRef.current = v; setLevel(v); }
    };
    meterRef.current = meter;
    meter.start().catch(() => { if (meterRef.current === meter) { meter.stop(); meterRef.current = null; } });
  }, []);

  const maybeAutoListen = useCallback(() => {
    // The greeting is spoken right when voice mode opens — not inside a user
    // gesture, so an automatic microphone start could be refused. Wait for the
    // first real exchange before auto-listening.
    if (continuousRef.current && sttSupported && !introRef.current) startListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sttSupported]);

  const finishSpeaking = useCallback((failed) => {
    if (selfStopRef.current) {
      selfStopRef.current = false;
      clearTimeout(speakWatchRef.current);
      return;
    }
    clearTimeout(speakWatchRef.current);
    setSpeaking(false);
    setPaused(false);
    if (failed) setError('I couldn’t play the response aloud, but the full text is below.');
    setBoth('ready');
    maybeAutoListen();
  }, [setBoth, maybeAutoListen]);

  const doSpeak = useCallback((text, truncated) => {
    if (!ttsSupported || !text) return;
    selfStopRef.current = false;
    clearTimeout(speakWatchRef.current);
    setSummaryOnly(truncated);
    const tts = getTTS();
    tts.speak(text, {
      lang: langRef.current,
      voiceURI: voiceURIRef.current,
      onstart: () => { clearTimeout(speakWatchRef.current); setSpeaking(true); setPaused(false); setError(null); setBoth('speaking'); },
      onend: () => finishSpeaking(false),
      onerror: () => finishSpeaking(true)
    });
    setSpeaking(true);
    setPaused(false);
    setError(null);
    setBoth('speaking');
    // Fail-safe: some engines never fire onstart/onend. If nothing is actually
    // playing shortly after we asked, release the state so the user can continue.
    speakWatchRef.current = setTimeout(() => {
      const ttsNow = ttsRef.current;
      if (stateRef.current === 'speaking' && !(ttsNow && ttsNow.speaking)) {
        finishSpeaking(false);
      }
    }, 3500);
  }, [ttsSupported, setBoth, finishSpeaking]);

  // ---- Public: listening ----

  const startListening = useCallback(() => {
    if (!sttSupported) {
      setError('Speech recognition isn’t supported in this browser. You can still type your request below.');
      setBoth('error');
      return;
    }
    if (recRef.current && recRef.current.isStarted()) {
      manualStopRef.current = true;
      recRef.current.stop();
      return;
    }
    const rec = createSpeechRecognizer(langRef.current);
    if (!rec.supported) {
      setError('Speech recognition isn’t supported in this browser. You can still type your request below.');
      setBoth('error');
      return;
    }
    if (recRef.current) { try { recRef.current.abort(); } catch {} }
    recRef.current = rec;
    pendingRef.current = '';
    haveFinalRef.current = '';
    manualStopRef.current = false;
    discardingRef.current = false;
    setCaptured('');
    setInterim('');
    setError(null);
    setLevel(0);
    setBoth('listening');

    // Optional live audio meter for the orb. Its own getUserMedia reuses the
    // already-granted permission; if it fails the orb just runs on state.
    startMeter();

    rec.start({
      onresult: ({ interim, final }) => {
        if (interim) pendingRef.current = interim;
        if (final) { haveFinalRef.current = final; pendingRef.current = final; }
        if (stateRef.current === 'listening') setInterim(interim || final || '');
      },
      onend: () => {
        recRef.current = null;
        stopMeter();
        setInterim('');
        if (discardingRef.current) { discardingRef.current = false; setBoth('idle'); return; }
        // An error already owns the state (fires before onend) — don't override it.
        if (stateRef.current === 'error') return;
        const text = (manualStopRef.current ? pendingRef.current : haveFinalRef.current).trim();
        manualStopRef.current = false;
        if (text) {
          setCaptured(text);
          setBoth('processing');
          if (onSubRef.current) onSubRef.current(text);
        } else if (stateRef.current === 'listening') {
          // The recognizer stopped without producing a transcript and without
          // reporting an error (blocked mic, lost Google service, etc.). Say
          // something instead of silently returning to "tap to start".
          setBoth('ready');
          setError('I didn’t hear anything — make sure the microphone is allowed and not muted, then tap the mic again.');
        }
      },
      onerror: (code, detail) => {
        recRef.current = null;
        stopMeter();
        setInterim('');
        if (discardingRef.current) { discardingRef.current = false; setBoth('idle'); return; }
        const message = sttErrorMessage(code, detail);
        setBoth(message ? 'error' : 'idle');
        if (message) setError(message);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sttSupported, setBoth, stopMeter, startMeter]);

  const stopListening = useCallback(() => {
    const r = recRef.current;
    if (r && r.isStarted()) {
      manualStopRef.current = true;
      r.stop();
    }
  }, []);

  const cancelListening = useCallback(() => {
    discardingRef.current = true;
    if (recRef.current) recRef.current.abort();
    stopMeter();
    setInterim('');
    setBoth('idle');
  }, [setBoth, stopMeter]);

  // ---- Public: speech ----

  const speakFull = useCallback(() => {
    const t = lastReplyRef.current;
    if (t) doSpeak(t, false);
  }, [doSpeak]);

  const pause = useCallback(() => {
    const tts = ttsRef.current;
    if (tts) tts.pause();
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    const tts = ttsRef.current;
    if (tts) tts.resume();
    setPaused(false);
  }, []);

  const stopSpeaking = useCallback(() => {
    const tts = ttsRef.current;
    if (tts) { selfStopRef.current = true; tts.stop(); }
    clearTimeout(speakWatchRef.current);
    setSpeaking(false);
    setPaused(false);
    setBoth('ready');
    maybeAutoListen();
  }, [setBoth, maybeAutoListen]);

  // Stop any speech and immediately re-open the microphone (interrupt mode).
  const interrupt = useCallback(() => {
    const tts = ttsRef.current;
    if (tts) { selfStopRef.current = true; tts.stop(); }
    clearTimeout(speakWatchRef.current);
    setSpeaking(false);
    setPaused(false);
    if (recRef.current && recRef.current.isStarted()) {
      manualStopRef.current = true;
      recRef.current.stop();
      return;
    }
    startListening();
  }, [startListening]);

  // ---- Public: host callbacks (BnexusChat) ----

  // Host finished generating a reply (from a voice request or a text request that
  // was in flight when voice mode opened). Plays it when spoken replies are on.
  const afterReply = useCallback((text) => {
    introRef.current = false;
    setIntro('');
    const t = String(text || '').trim();
    lastReplyRef.current = t;
    clearTimeout(speakWatchRef.current);
    if (!t || !speechRef.current || !ttsSupported) { setBoth('ready'); maybeAutoListen(); return; }
    const s = spokenSummary(t);
    doSpeak(s.text, s.truncated);
  }, [ttsSupported, setBoth, maybeAutoListen, doSpeak]);

  // A voice request was cancelled/stopped mid-reply — no speech, back to a
  // usable state.
  const onRequestCancel = useCallback(() => {
    introRef.current = false;
    setIntro('');
    setBoth('ready');
    maybeAutoListen();
  }, [setBoth, maybeAutoListen]);

  const onRequestError = useCallback((msg) => {
    introRef.current = false;
    setIntro('');
    setBoth('error');
    setError(msg || 'Sorry, something went wrong on the backend. Please try again.');
  }, [setBoth]);

  // Voice mode opened while a text-mode request was still streaming.
  const syncToProcessing = useCallback(() => {
    setBoth('processing');
  }, [setBoth]);

  // ---- Public: lifecycle ----

  // Audio input devices available on this machine. Refreshed on mount and when
  // the platform reports a change (device plugged/unplugged).
  const refreshDevices = useCallback(async () => {
    const list = await listAudioDevices();
    setDevices(list);
    if (micDevRef.current && !list.some(d => d.deviceId === micDevRef.current)) {
      micDevRef.current = '';
      setMicDeviceId('');
    }
  }, []);

  useEffect(() => {
    refreshDevices();
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (md && md.addEventListener) {
      md.addEventListener('devicechange', refreshDevices);
      return () => md.removeEventListener('devicechange', refreshDevices);
    }
  }, [refreshDevices]);

  // Browsers hide device labels until the page holds microphone permission, so
  // request a silent audio stream once when voice mode opens — that unlocks the
  // real names for the picker. Fails silently: the picker then shows generic
  // entries, and the first tap on the mic grants permission anyway.
  const warmDeviceLabels = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach(t => t.stop());
    } catch { /* denied or no mic — nothing to populate */ }
    refreshDevices();
  }, [refreshDevices]);

  // Let the user pick which microphone BnexusAI watches. Persisted per browser.
  // Speech recognition itself always uses the browser's default input, so this
  // drives the live level meter (getUserMedia). If a session is already running,
  // restart the meter on the newly chosen device right away.
  const selectMic = useCallback((id) => {
    micDevRef.current = id;
    setMicDeviceId(id);
    try { localStorage.setItem('bnexus_voice_mic', id); } catch {}
    if (stateRef.current === 'listening') {
      stopMeter();
      startMeter();
    }
  }, [stopMeter, startMeter]);

  const activate = useCallback(() => {
    setError(null);
    setInterim('');
    setCaptured('');
    setIntro(VOICE_GREETING);
    // Speak the welcome when voice mode starts and spoken replies are on —
    // otherwise just show it in the transcript.
    if (ttsSupported && speechRef.current) {
      doSpeak(VOICE_GREETING, false);
    } else {
      setBoth('idle');
    }
    if (ttsSupported) {
      const tts = getTTS();
      setVoices(tts.getVoices());
      if (!tts.getVoices().length) {
        window.speechSynthesis.onvoiceschanged = () => setVoices(tts.getVoices());
      }
    }
    warmDeviceLabels();
  }, [ttsSupported, setBoth, warmDeviceLabels, doSpeak]);

  const teardown = useCallback(() => {
    selfStopRef.current = true;
    const rec = recRef.current;
    if (rec) { discardingRef.current = true; rec.abort(); recRef.current = null; }
    if (ttsRef.current) ttsRef.current.stop();
    stopMeter();
    clearTimeout(speakWatchRef.current);
    if (window && window.speechSynthesis) window.speechSynthesis.onvoiceschanged = null;
  }, [stopMeter]);

  useEffect(() => () => teardown(), [teardown]);

  return {
    available: { stt: sttSupported, tts: ttsSupported },
    state,
    error,
    interim,
    captured,
    level,
    speaking,
    paused,
    speechEnabled,
    continuous,
    lang,
    voices,
    voiceURI,
    summaryOnly,
    devices,
    micDeviceId,
    intro,
    setSpeechEnabled,
    setContinuous,
    setLang,
    setVoiceURI,
    selectMic,
    startListening,
    stopListening,
    cancelListening,
    interrupt,
    speakFull,
    pause,
    resume,
    stopSpeaking,
    afterReply,
    onRequestCancel,
    onRequestError,
    syncToProcessing,
    activate,
    teardown,
    spokenSummaryMax: spokenSummaryMax()
  };
}