import { useState } from 'react';
import VoiceOrb from './VoiceOrb';
import AiSendButton from './AiSendButton';
import { langSetting } from './voiceSpeech';
import './bnexus-voice.css';

const STATUS = {
  idle: { title: 'BnexusAI', sub: 'Ready when you are' },
  listening: { title: 'Listening…', sub: 'Speak naturally. I’m here.' },
  processing: { title: 'Thinking…', sub: 'Let me work that out.' },
  speaking: { title: 'BnexusAI is speaking…', sub: '' },
  ready: { title: 'BnexusAI', sub: 'Anything else?' },
  error: { title: 'Something went wrong', sub: 'You can retry or type below.' }
};

// Immersive voice workspace. Renders the orbital orb, the live status, the
// current exchange, and all voice controls. It never talks to the backend — the
// host (BnexusChat) drives it via props and submits recognised text through the
// same authenticated /bnexus API as typed questions.
export default function BnexusVoiceOverlay({
  state = 'idle',
  error = null,
  interim = '',
  captured = '',
  assistantText = '',
  level = 0,
  speaking = false,
  paused = false,
  speechEnabled = true,
  continuous = false,
  lang = 'en',
  voices = [],
  voiceURI = '',
  summaryOnly = false,
  busyStep = '',
  available = { stt: true, tts: true },
  devices = [],
  micDeviceId = '',
  intro = '',
  onMic,
  onCancel,
  onPause,
  onResume,
  onStopSpeaking,
  onStopProcessing,
  onSpeakFull,
  onToggleSpeech,
  onToggleContinuous,
  onLang,
  onVoiceURI,
  onMicDevice,
  onSendText,
  onClose
}) {
  const [text, setText] = useState('');
  const micDisabled = state === 'processing';
  const micLabel = state === 'listening'
    ? 'Done — send what I heard'
    : state === 'speaking'
      ? 'Interrupt and listen again'
      : state === 'error'
        ? 'Retry'
        : 'Start listening';

  const title = STATUS[state] ? STATUS[state].title : 'BnexusAI';
  const sub = state === 'processing' && busyStep ? busyStep : (STATUS[state] ? STATUS[state].sub : '');

  const showTurn = ['processing', 'speaking', 'ready'].includes(state) && !!captured;
  const langCode = langSetting(lang).label;

  // Keep the voice picker sane: voices for the active language plus English.
  const prefix = langSetting(lang).tts.split('-')[0];
  const voiceList = voices.filter(v => {
    const vc = (v.lang || '').split('-')[0];
    return vc === prefix || vc === 'en';
  }).slice(0, 12);

  const deviceName = (d, i) => d.label || (d.deviceId.includes('default') ? 'Default microphone' : `Microphone ${i + 1}`);

  const submitText = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || state === 'processing') return;
    setText('');
    onSendText(t);
  };

  return (
    <div className="bnexus-voice" role="region" aria-label="BnexusAI voice mode">
      <div className="voice-top">
        <div className="voice-brand">
          <span className="voice-brand-n">N</span>
          <span>BNEXUSAI</span>
        </div>
        <span className="voice-status-badge">{title}</span>
        <button className="voice-close" type="button" aria-label="Exit voice mode and return to text chat" onClick={onClose}>✕</button>
      </div>

      <div className="voice-stage">
        <VoiceOrb state={state} level={level} />

        <div className="voice-copy" aria-live="polite">
          <h2 className="voice-title" style={{ margin: 0 }}>{title}</h2>
          {sub && <div className="voice-sub">{sub}</div>}
          {error && <div className="voice-error">{error}</div>}
        </div>

        <div className="voice-transcript" aria-live="polite">
          {intro && (
            <div className="voice-utter voice-ai">{intro}</div>
          )}
          {state === 'listening' && interim && (
            <div className="voice-utter voice-live">“{interim}”</div>
          )}
          {state === 'listening' && !interim && (
            <div className="voice-utter voice-live" style={{ opacity: .55 }}>Listening for your request…</div>
          )}
          {showTurn && (
            <>
              <div className="voice-utter voice-you">You: {captured}</div>
              {assistantText && <div className="voice-utter voice-ai">{assistantText}</div>}
            </>
          )}
        </div>
      </div>

      <div className="voice-controls">
        <div className="voice-settings">
          {available.tts && (
            <button
              type="button"
              className="voice-toggle"
              aria-pressed={speechEnabled}
              onClick={onToggleSpeech}
              title="Read BnexusAI's replies aloud"
            >
              <span className="dot" aria-hidden="true" /> Spoken replies
            </button>
          )}
          {available.stt && (
            <button
              type="button"
              className="voice-toggle"
              aria-pressed={continuous}
              onClick={onToggleContinuous}
              title="Automatically re-open the microphone after an answer"
            >
              <span className="dot" aria-hidden="true" /> Continuous conversation
            </button>
          )}
          <select
            value={lang}
            onChange={e => onLang(e.target.value)}
            aria-label="Voice language"
            title="Language for speech recognition and spoken replies"
          >
            {['en', 'am', 'om', 'es', 'fr'].map(c => (
              <option key={c} value={c}>{langSetting(c).label}</option>
            ))}
          </select>
          {available.tts && voiceURI !== undefined && voiceList.length > 0 && (
            <select
              value={voiceURI}
              onChange={e => onVoiceURI(e.target.value)}
              aria-label="Spoken voice"
              title="Text-to-speech voice"
            >
              <option value="">Default voice ({langCode})</option>
              {voiceList.map(v => (
                <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>
              ))}
            </select>
          )}
          {available.stt && devices.length > 1 && (
            <select
              value={micDeviceId}
              onChange={e => onMicDevice(e.target.value)}
              aria-label="Microphone"
              title="Microphone BnexusAI watches for the live level meter. Speech recognition follows the browser's default microphone."
            >
              <option value="">Default microphone</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{deviceName(d, i)}</option>
              ))}
            </select>
          )}
        </div>
        {available.stt && devices.length > 1 && (
          <div className="voice-note">Microphone picker controls the live level meter — speech recognition uses the browser's default mic.</div>
        )}
        {!available.stt && (
          <div className="voice-note">This browser doesn't support speech recognition — type your request below and BnexusAI will answer aloud.</div>
        )}

        <div className="voice-mic-row">
          {state === 'listening' && (
            <button className="voice-chip voice-danger" type="button" onClick={onCancel} aria-label="Cancel listening">
              Cancel
            </button>
          )}
          {state === 'speaking' && (
            <div className="voice-speak-ctrls">
              <button className="voice-chip" type="button" onClick={paused ? onResume : onPause} aria-label={paused ? 'Resume speech' : 'Pause speech'}>
                {paused ? '▶ Resume' : '❚❚ Pause'}
              </button>
              <button className="voice-chip voice-danger" type="button" onClick={onStopSpeaking} aria-label="Stop speech">
                Stop
              </button>
              {summaryOnly && (
                <button className="voice-chip" type="button" onClick={onSpeakFull} aria-label="Read the full response aloud">
                  Read full reply
                </button>
              )}
            </div>
          )}
          {state === 'processing' && (
            <button className="voice-chip voice-danger" type="button" onClick={onStopProcessing} aria-label="Stop generating">
              Stop generating
            </button>
          )}

          <button
            className={`voice-mic${speaking && state === 'speaking' ? ' is-speaking' : ''}`}
            type="button"
            onClick={onMic}
            disabled={micDisabled}
            aria-label={micLabel}
            title={micLabel}
          >
            <MicIcon width={30} height={30} />
          </button>
        </div>

        <form className="voice-text-fallback" onSubmit={submitText}>
          <input
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder="Or type your request here and press Enter…"
            aria-label="Text input fallback"
            disabled={state === 'processing'}
          />
          <AiSendButton
            busy={false}
            disabled={state === 'processing' || !text.trim()}
            onSend={submitText}
            onStop={onStopProcessing}
          />
        </form>
      </div>
    </div>
  );
}

function MicIcon({ width = 24, height = 24 }) {
  return (
    <svg width={width} height={height} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
      <path d="M12 18v4" />
      <path d="M8 22h8" />
    </svg>
  );
}