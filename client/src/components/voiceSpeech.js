// Browser speech services for the BnexusAI voice workspace.
//
// Speech-to-text uses the Web Speech API (SpeechRecognition) and text-to-speech
// uses the Web Speech API (speechSynthesis). Both are browser-native, run on the
// device / service the browser provides, and need no server involvement — the
// recognized TEXT is then submitted through the same authenticated /bnexus
// backend, so speech can never bypass the existing orchestration layer.
//
// Each service is wrapped behind a tiny adapter so the interface can be swapped
// for a dedicated STT/TTS engine later without touching the voice UI.

export function detectStt() {
  if (typeof window === 'undefined') return false;
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function detectTts() {
  return typeof window !== 'undefined' && !!('speechSynthesis' in window);
}

// Languages exposed in the voice settings. `stt` and `tts` are the BCP-47 tags
// browsers understand; availability varies by browser and OS, so failures are
// surfaced through the error state instead of being assumed to work.
export const VOICE_LANGS = [
  { code: 'en', label: 'English', stt: 'en-US', tts: 'en-US' },
  { code: 'am', label: 'Amharic', stt: 'am-ET', tts: 'am-ET' },
  { code: 'om', label: 'Afaan Oromoo', stt: 'om-ET', tts: 'om-ET' },
  { code: 'es', label: 'Spanish', stt: 'es-ES', tts: 'es-ES' },
  { code: 'fr', label: 'French', stt: 'fr-FR', tts: 'fr-FR' }
];

export function langSetting(code) {
  return VOICE_LANGS.find(l => l.code === code) || VOICE_LANGS[0];
}

export function sttErrorMessage(code, detail) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access is blocked. Allow the microphone for this site in your browser, then tap the mic to try again.';
    case 'security':
      return 'Voice needs a secure connection. Open this app over HTTPS or localhost (not http LAN addresses), then try again.';
    case 'start-failed':
      return detail || 'Speech recognition could not start. Open this app over HTTPS or localhost and allow the microphone.';
    case 'no-speech':
      return 'I didn’t catch that — tap the mic and speak again.';
    case 'audio-capture':
      return 'No microphone is available. Check your device settings or type your request below.';
    case 'network':
      return 'Speech recognition lost its network connection. Try again or type your request.';
    case 'language-not-supported':
      return 'Your browser has no speech recognition for that language. Pick another language or type.';
    case 'aborted':
      return '';
    default:
      return detail || 'Speech recognition hit a problem. Try again or type your request.';
  }
}

// Web Speech API speech-to-text adapter. `start()` receives the event handlers
// for the current listening session; interim results render live, final results
// are what actually gets submitted.
export function createSpeechRecognizer(langCode) {
  if (!detectStt()) {
    return {
      supported: false,
      start() {},
      stop() {},
      abort() {}
    };
  }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const rec = new SR();
  const setting = langSetting(langCode);
  rec.lang = setting.stt;
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let stopped = false;
  let started = false;

  return {
    supported: true,
    start(handlers) {
      stopped = false;
      started = true;
      rec.onresult = (ev) => {
        let interim = '';
        let final = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          const t = r[0] && r[0].transcript ? r[0].transcript : '';
          if (r.isFinal) final += t;
          else interim += t;
        }
        if (handlers.onresult) handlers.onresult({ interim, final });
      };
      rec.onerror = (ev) => {
        if (handlers.onerror) handlers.onerror(ev.error || 'unknown', ev.message || '');
      };
      rec.onend = () => {
        started = false;
        if (handlers.onend) handlers.onend();
      };
      try {
        rec.start();
      } catch (e) {
        // Chrome throws synchronously when the mic is blocked or start() is not
        // allowed (e.g. lost user activation). Surface it as a recognizer error so
        // the UI never looks stuck in "Listening…".
        started = false;
        if (handlers.onerror) {
          handlers.onerror(
            e && e.name === 'NotAllowedError' ? 'not-allowed'
              : e && e.name === 'SecurityError' ? 'security'
                : 'start-failed',
            (e && e.message) || 'Speech recognition could not start.'
          );
        }
        if (handlers.onend) handlers.onend();
      }
    },
    isStarted() { return started; },
    stop() {
      if (started && !stopped) {
        stopped = true;
        try { rec.stop(); } catch { /* already stopped */ }
      }
    },
    abort() {
      if (started) {
        stopped = true;
        started = false;
        try { rec.abort(); } catch { /* already stopped */ }
      }
    }
  };
}

// Available audio input devices for the voice workspace. Labels only appear
// after the page has been granted microphone permission, so `warmDevices` in the
// hook requests a silent audio stream once when voice mode opens.
export async function listAudioDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'audioinput');
  } catch { return []; }
}

// Real-time microphone level meter (RMS of the incoming audio). Purely for the
// orb reacting to how loud the user speaks — recognition itself is handled by
// SpeechRecognition, which always uses the browser's default input device and
// cannot be pointed at another mic. This meter CAN: pass the user-selected
// `deviceId` so the visual level reflects the chosen microphone. Fails softly:
// if metering is unavailable the orb simply animates on state alone.
export function createMicMeter(deviceId = '') {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return null;
  }
  let ctx = null;
  let analyser = null;
  let stream = null;
  let raf = 0;
  let running = false;
  const api = {
    onLevel: null,
    async start() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true
      });
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      running = true;
      let last = 0;
      const tick = () => {
        if (!running) return;
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        // Smooth so the orb doesn't flicker: blend 30% new value.
        const smoothed = last + (rms - last) * 0.35;
        last = smoothed;
        if (api.onLevel) api.onLevel(Math.min(1, smoothed * 3));
        raf = requestAnimationFrame(tick);
      };
      tick();
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
      if (ctx) { ctx.close().catch(() => {}); ctx = null; analyser = null; }
    }
  };
  return api;
}

// ---- Text-to-speech ----

const SUMMARY_MAX = 360;

// Recast long replies for the speaker: read the first few sentences out loud and
// tell the user the full text is below (with a "read full reply" control), so we
// never dump an entire generated exam or report into the audio.
export function spokenSummary(text) {
  const t = String(text || '').trim();
  if (t.length <= SUMMARY_MAX) return { text: t, truncated: false };
  let cut = t.slice(0, SUMMARY_MAX);
  const end = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'), cut.lastIndexOf('…'));
  if (end > SUMMARY_MAX * 0.55) cut = cut.slice(0, end + 1);
  return {
    text: `${cut} … That was the short version. I've written the full answer below.`,
    truncated: true
  };
}

export function spokenSummaryMax() {
  return SUMMARY_MAX;
}

// Web Speech API text-to-speech adapter. One utterance at a time (it cancels any
// previous one before speaking, so speech never overlaps). Events report real
// playback state through the callbacks.
export function createTTS() {
  if (!detectTts()) {
    return {
      supported: false,
      getVoices() { return []; },
      speak() {},
      pause() {},
      resume() {},
      stop() {},
      get speaking() { return false; },
      get paused() { return false; }
    };
  }
  return {
    supported: true,
    getVoices() {
      return window.speechSynthesis.getVoices();
    },
    speak(text, opts = {}) {
      window.speechSynthesis.cancel();
      const voices = window.speechSynthesis.getVoices();
      const wantedLang = langSetting(opts.lang).tts;
      const voice = voices.find(v => opts.voiceURI && v.voiceURI === opts.voiceURI)
        || (wantedLang && voices.find(v => v.lang && v.lang.toLowerCase().startsWith(wantedLang.toLowerCase())))
        || voices.find(v => /^en/i.test(v.lang || ''))
        || null;
      const u = new SpeechSynthesisUtterance(text);
      if (voice) u.voice = voice;
      if (wantedLang) u.lang = wantedLang;
      u.rate = 1;
      u.pitch = 1;
      u.volume = 1;
      u.onstart = () => { if (opts.onstart) opts.onstart(); };
      u.onend = () => { if (opts.onend) opts.onend(); };
      u.onerror = () => { if (opts.onerror) opts.onerror(); };
      window.speechSynthesis.speak(u);
    },
    pause() {
      if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
      }
    },
    resume() {
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    },
    stop() {
      window.speechSynthesis.cancel();
    },
    get speaking() { return window.speechSynthesis.speaking; },
    get paused() { return window.speechSynthesis.paused; }
  };
}