import './bnexus.css';

// Icon-only send button shared by every AI chat UI. While the AI is working it
// becomes a red square that stops the in-flight request.
export default function AiSendButton({ busy = false, disabled = false, onSend, onStop }) {
  return (
    <button
      type="button"
      className={busy ? 'bnexus-send-btn bnexus-stop-btn' : 'bnexus-send-btn'}
      onClick={busy ? onStop : onSend}
      disabled={disabled}
      title={busy ? 'Stop generating' : 'Send'}
      aria-label={busy ? 'Stop generating' : 'Send'}
    >
      {busy ? <StopIcon /> : <SendIcon />}
    </button>
  );
}

function SendIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4z" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2" />
    </svg>
  );
}