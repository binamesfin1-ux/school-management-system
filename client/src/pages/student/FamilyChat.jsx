import { useEffect, useRef, useState } from 'react';
import api, { WS_URL } from '../../api';
import Icon from '../../components/Icon';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import '../pages.css';
import '../../components/premium.css';
import '../parent/familyPortal.css';

function timeOf(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
}

export default function StudentFamilyChat() {
  const [thread, setThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);

  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await api.get('/family/student/chat');
      setThread(res.data.thread || null);
      setMessages(res.data.messages || []);
      setError('');
    } catch (e) {
      setError(e?.response?.data?.error || 'Could not load your family conversation.');
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return undefined;

    let ws;
    let closed = false;
    let retry;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}&portal=student`);
      } catch {
        retry = setTimeout(connect, 4000);
        return;
      }
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 4000); };
      ws.onerror = () => { try { ws.close(); } catch { /* already closing */ } };
      ws.onmessage = (event) => {
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data.type !== 'family_message' || !data.message) return;
        load(true);
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages]);

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/family/student/chat/messages', { content: text.trim() });
      setMessages(prev => [...prev, res.data.message]);
      setText('');
    } catch (e) {
      setError(e?.response?.data?.error || 'Message could not be sent.');
    }
    setBusy(false);
  };

  const sendVoice = async (formData) => {
    const res = await api.post('/family/student/chat/voice', formData);
    setMessages(prev => [...prev, res.data.message]);
  };

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Family</span>
          <h1 className="pm-title">Chat with your family</h1>
          <p className="pm-subtitle">
            This conversation is private to you and your family. School authorities cannot see it.
          </p>
          <div className="pm-chips">
            <span className="pm-chip is-accent"><Icon name="heart" size={13} />Family only</span>
            <span className="pm-chip">{messages.length} message{messages.length === 1 ? '' : 's'}</span>
          </div>
        </div>
      </section>

      {error && <div className="pm-alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}

      <section className="pm-panel fp-conversation">
        <div className="pm-panel-head">
          <div className="fp-child-head">
            <div className="fp-child-avatar">{(messages.find(m => m.senderType === 'parent')?.senderName || 'F')[0]?.toUpperCase()}</div>
            <div>
              <h2 className="pm-panel-title">
                {messages.find(m => m.senderType === 'parent')?.senderName || 'Your family'}
              </h2>
              <p className="pm-muted">Private family conversation</p>
            </div>
          </div>
          <span className="pm-badge blue"><Icon name="lock" size={11} />Family only</span>
        </div>

        <div className="fp-chat">
          {loading ? (
            <div className="pm-skeleton" style={{ height: 120 }} />
          ) : messages.length === 0 ? (
            <div className="pm-empty">
              <span className="pm-empty-icon"><Icon name="chat" size={18} /></span>
              <div>
                <strong>No family messages yet</strong>
                <p>Send the first message to your family.</p>
              </div>
            </div>
          ) : messages.map((message, index) => {
            const mine = message.senderType === 'student';
            return (
              <div key={message._id || index} className={`fp-bubble-row${mine ? ' is-mine' : ''}`}>
                <div className="fp-bubble">
                  <div className="fp-bubble-meta">
                    {message.senderName || message.senderType} - {timeOf(message.createdAt)}
                  </div>
                  {message.isVoice ? (
                    <VoicePlayer
                      src={message.filePath || ''}
                      durationSeconds={message.durationSeconds || message.duration}
                      mine={mine}
                    />
                  ) : (
                    <div className="fp-bubble-text">{message.content}</div>
                  )}
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        <div className="fp-composer">
          <input
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Write to your family."
            disabled={busy}
            aria-label="Message your family"
          />
          <VoiceRecorder onSend={sendVoice} disabled={!thread} />
          <button className="btn btn-primary" onClick={send} disabled={busy || !text.trim()}>
            <Icon name="send" size={15} /> {busy ? 'Sending...' : 'Send'}
          </button>
        </div>
        <div className="fp-composer-note">
          Only you and your linked family members can read this conversation.
        </div>
      </section>
    </div>
  );
}
