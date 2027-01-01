import { useEffect, useRef, useState } from 'react';

// Browsers hand back different containers for a recording (webm on Chrome,
// mp4 on Safari), so the real mimeType is read back off the recorder instead
// of being assumed.
function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac'
  ];
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch  {}
  }
  return '';
}

function extForMime(mimeType) {
  if (!mimeType) return 'webm';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('aac')) return 'aac';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
}

export const canRecordVoice = () => (
  typeof window !== 'undefined'
  && typeof window.MediaRecorder !== 'undefined'
  && !!navigator.mediaDevices?.getUserMedia
);

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Renders a playable voice note. Replaced the raw <audio> tag so a note reads
// as a message ("0:07 · Voice message") rather than a browser widget.
export function VoicePlayer({ src, durationSeconds, mine }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [length, setLength] = useState(durationSeconds || 0);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => setProgress(el.currentTime);
    const onMeta = () => setLength(Number.isFinite(el.duration) ? el.duration : (durationSeconds || 0));
    const onEnd = () => { setPlaying(false); setProgress(0); };
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('ended', onEnd);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('ended', onEnd);
    };
  }, [durationSeconds]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const total = length || durationSeconds || 0;
  const pct = total > 0 ? Math.min(100, (progress / total) * 100) : 0;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 190 }}>
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
        style={{
          width: 32, height: 32, borderRadius: '50%', flexShrink: 0, cursor: 'pointer',
          border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: mine ? 'rgba(255,255,255,.22)' : 'var(--primary)',
          color: '#fff', fontSize: 13, padding: 0
        }}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <div style={{ flex: 1, minWidth: 90 }}>
        <div style={{ height: 4, borderRadius: 2, background: mine ? 'rgba(255,255,255,.28)' : 'rgba(255,255,255,.12)', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: mine ? '#fff' : 'var(--primary)', transition: 'width .1s linear' }} />
        </div>
        <div style={{ fontSize: 10, marginTop: 4, color: mine ? 'rgba(255,255,255,.65)' : 'var(--text-muted)' }}>
          {formatDuration(playing || progress > 0 ? progress : total)}
        </div>
      </div>
      {src && <audio ref={audioRef} src={src} preload="metadata" style={{ display: 'none' }} />}
    </div>
  );
}

// Hold-to-talk style recorder shared by student chat, parent messages and the
// family portal, so a voice note behaves the same everywhere.
export function VoiceRecorder({ onSend, disabled, maxSeconds = 300 }) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);

  const cleanup = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  };

  useEffect(() => () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') recorderRef.current.stop();
    cleanup();
  }, []);

  const start = async () => {
    if (recording || sending) return;
    setError('');
    if (!canRecordVoice()) {
      setError('Voice recording is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      cancelledRef.current = false;

      recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        cleanup();
        setRecording(false);
        setElapsed(0);
        const seconds = Math.round((Date.now() - startedAtRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (cancelledRef.current || seconds < 1 || blob.size === 0) return;

        setSending(true);
        try {
          const fd = new FormData();
          fd.append('audio', blob, `voice.${extForMime(blob.type)}`);
          fd.append('durationSeconds', String(seconds));
          await onSend(fd, seconds);
        } catch (e) {
          setError(e?.response?.data?.error || 'Voice message could not be sent.');
        } finally {
          setSending(false);
        }
      };

      recorderRef.current = recorder;
      startedAtRef.current = Date.now();
      recorder.start();
      setRecording(true);
      setElapsed(0);
      timerRef.current = setInterval(() => {
        const s = Math.round((Date.now() - startedAtRef.current) / 1000);
        setElapsed(s);
        if (s >= maxSeconds) stop();
      }, 250);
    } catch (e) {
      cleanup();
      setError(
        e?.name === 'NotAllowedError'
          ? 'Microphone permission was denied.'
          : 'Microphone is unavailable on this device.'
      );
    }
  };

  const stop = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') recorderRef.current.stop();
    recorderRef.current = null;
  };

  const cancel = () => {
    cancelledRef.current = true;
    stop();
  };

  if (error && !recording) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={start}
        disabled={disabled}
        title={error}
        style={{ color: 'var(--text-muted)' }}
      >
        🎙️
      </button>
    );
  }

  if (!recording) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={start}
        disabled={disabled || sending}
        title={sending ? 'Sending voice message' : 'Record a voice message'}
        aria-label="Record a voice message"
      >
        {sending ? '…' : '🎙️'}
      </button>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', borderRadius: 20, background: 'rgba(239,68,68,.12)', border: '1px solid rgba(239,68,68,.3)' }}>
      <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#ef4444', animation: 'pulse 1s infinite' }} />
      <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', color: 'var(--text-main)' }}>{formatDuration(elapsed)}</span>
      <button type="button" className="btn btn-primary btn-sm" onClick={stop} style={{ padding: '3px 10px', fontSize: 12 }}>Send</button>
      <button type="button" onClick={cancel} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 12, cursor: 'pointer' }}>Cancel</button>
    </div>
  );
}
