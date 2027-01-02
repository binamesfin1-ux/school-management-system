import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon';
import AiSendButton from '../AiSendButton';

const MAX = 2000;

// Premium message composer: grows with the text, Enter sends and Shift+Enter
// adds a line, and a mic button (when the browser supports speech) dictates into
// the same field. `leading` is the composer toolbar row where the page puts its
// subject/model pickers and connection status, keeping them out of the header.
export default function Composer({
  value, onChange, onSend, onStop, busy = false, disabled = false,
  placeholder = 'Ask anything…', onFocusRef, leading = null
}) {
  const taRef = useRef(null);
  const recRef = useRef(null);
  const [listening, setListening] = useState(false);
  const [voiceAvailable, setVoiceAvailable] = useState(false);

  useEffect(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    setVoiceAvailable(!!SR);
  }, []);

  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  useEffect(() => { if (onFocusRef) onFocusRef.current = () => taRef.current?.focus(); }, [onFocusRef]);

  const submit = () => {
    if (busy || disabled) return;
    if (!value.trim()) return;
    onSend();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const toggleMic = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (ev) => {
      const text = Array.from(ev.results).map(r => r[0].transcript).join(' ');
      onChange(`${value ? `${value} ` : ''}${text}`.slice(0, MAX));
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    try { rec.start(); setListening(true); } catch { setListening(false); }
  };

  const overLimit = value.length > MAX;

  return (
    <div className="studio-composer">
      <div className={`studio-composer-box${listening ? ' is-listening' : ''}`}>
        <textarea
          ref={taRef}
          className="studio-composer-input"
          value={value}
          onChange={(e) => onChange(e.target.value.slice(0, MAX + 40))}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          rows={1}
          disabled={disabled}
          aria-label="Your question"
        />
        <div className="studio-composer-bar">
          <div className="studio-composer-leading">{leading}</div>
          <div className="studio-composer-tools">
            {voiceAvailable && (
              <button
                type="button"
                className={`studio-icon-btn${listening ? ' is-listening' : ''}`}
                onClick={toggleMic}
                disabled={disabled || busy}
                title={listening ? 'Stop dictating' : 'Dictate your question'}
                aria-label={listening ? 'Stop dictating' : 'Dictate your question'}
              >
                <Icon name="mic" size={17} />
              </button>
            )}
            <span className="studio-composer-count">{value.length}/{MAX}</span>
            <AiSendButton busy={busy} disabled={disabled || overLimit || !value.trim()} onSend={submit} onStop={onStop} />
          </div>
        </div>
      </div>
      <div className="studio-composer-hint">
        Enter to send · Shift+Enter for a new line
        {overLimit && <span className="studio-composer-warn"> · {value.length - MAX} over the limit</span>}
      </div>
    </div>
  );
}
