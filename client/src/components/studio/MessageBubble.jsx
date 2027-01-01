import { useState } from 'react';
import Icon from '../Icon';
import Markdown from './Markdown';
import { FOLLOW_UPS } from './studioUtils';

function ActionButton({ icon, label, onClick, active, disabled, title }) {
  return (
    <button
      type="button"
      className={`studio-msg-action${active ? ' is-active' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-label={title || label}
    >
      <Icon name={icon} size={13} />
      <span>{label}</span>
    </button>
  );
}

export default function MessageBubble({
  message, streaming = false, canRegenerate = false,
  onFollowUp, onRegenerate, onSave, saved = false
}) {
  const isAI = message.role === 'ai';
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };

  const speak = () => {
    try {
      if (!window.speechSynthesis) return;
      const u = new SpeechSynthesisUtterance(message.text || '');
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch { /* speech unavailable */ }
  };

  return (
    <div className={`studio-msg ${isAI ? 'is-ai' : 'is-me'}`}>
      {isAI && <span className="studio-avatar" aria-hidden="true">N</span>}
      <div className="studio-msg-body">
        <div className="studio-bubble">
          {isAI ? <Markdown>{message.text || ''}</Markdown> : <p className="studio-usertext">{message.text}</p>}
          {streaming && <span className="bnexus-caret" />}
        </div>

        {isAI && !streaming && (
          <div className="studio-msg-tools">
            <ActionButton icon="fileText" label={copied ? 'Copied' : 'Copy'} onClick={copy} />
            <ActionButton icon="refresh" label="Regenerate" onClick={onRegenerate} disabled={!canRegenerate} title={canRegenerate ? 'Regenerate this answer' : 'Only the latest answer can be regenerated'} />
            <ActionButton icon="star" label={saved ? 'Saved' : 'Save'} onClick={() => onSave?.(message)} active={saved} />
            <ActionButton icon="mic" label="Listen" onClick={speak} />
          </div>
        )}

        {isAI && !streaming && (
          <div className="studio-followups">
            {FOLLOW_UPS.map(f => (
              <button key={f.key} type="button" className="studio-followup" onClick={() => onFollowUp?.(f)}>
                <Icon name={f.icon} size={12} /> {f.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
