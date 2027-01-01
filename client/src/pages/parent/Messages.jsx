import { useState, useEffect, useRef } from 'react';
import api, { WS_URL } from '../../api';
import Icon from '../../components/Icon';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import FamilySearch from '../../components/FamilySearch';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

function previewOf(thread) {
  if (!thread?.last) return 'No messages yet';
  if (thread.last.isVoice) return 'Voice note';
  return thread.last.content || 'No messages yet';
}

function timeOf(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
}

export default function ParentMessages() {
  const [threads, setThreads] = useState([]);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [highlightId, setHighlightId] = useState(null);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const bottomRef = useRef(null);
  // The socket effect opens once and would otherwise freeze `active` at its
  // first-render value (null), so reads go through this ref instead.
  const activeRef = useRef(null);

  const loadThreads = (quiet = false) => {
    if (!quiet) setThreadsLoading(true);
    api.get('/family/threads')
      .then(res => setThreads(res.data.threads || []))
      .catch(() => setError('Could not load your message threads.'))
      .finally(() => setThreadsLoading(false));
  };

  useEffect(() => {
    loadThreads();
  }, []);

  // One socket for the whole page, opened once.
  //
  // The hub authenticates from the query string, exactly as the staff and
  // student chats do. A live frame for an unknown thread also refreshes the
  // thread list, so the first message from the school appears without a reload.
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return undefined;

    let ws;
    let closed = false;
    let retry;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}&portal=parent`);
      } catch {
        retry = setTimeout(connect, 4000);
        return;
      }
      ws.onclose = () => {
        if (!closed) retry = setTimeout(connect, 4000);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* already closing */ } };
      ws.onmessage = (e) => {
        let d;
        try { d = JSON.parse(e.data); } catch { return; }
        if (d.type !== 'family_message' || !d.message) return;
        // Only append when the frame belongs to the thread on screen. A message
        // for another child must update the sidebar, not the open conversation.
        const isActive = Boolean(activeRef.current && d.studentId === activeRef.current.studentId);
        if (isActive) {
          setMessages(prev => (prev.some(m => m._id === d.message._id) ? prev : [...prev, d.message]));
          // Mark the live message read on the server too, otherwise reopening
          // the thread would show it as unread again.
          api.get(`/family/messages/${d.studentId}`)
            .then(r => setMessages(r.data.messages || []))
            .catch(() => {});
        }
        api.get('/family/threads')
          .then(r => {
            const next = r.data.threads || [];
            setThreads(isActive
              ? next.map(t => (String(t.studentId) === String(d.studentId) ? { ...t, unread: 0 } : t))
              : next);
          })
          .catch(() => {});
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
  }, []);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  const openThread = async (t) => {
    setActive(t);
    activeRef.current = t;
    setError('');
    setMessagesLoading(true);
    setThreads(prev => prev.map(thread => (
      String(thread.studentId) === String(t.studentId) ? { ...thread, unread: 0 } : thread
    )));
    const res = await api.get(`/family/messages/${t.studentId}`).catch(() => null);
    setMessages(res ? res.data.messages || [] : []);
    setMessagesLoading(false);
  };

  // A search hit carries the studentId, so the right thread opens even when it
  // is not the one currently selected.
  const jumpToHit = async (hit) => {
    setHighlightId(hit._id);
    if (!active || active.studentId !== hit.studentId) {
      const found = threads.find(t => t.studentId === hit.studentId);
      const target = found || { studentId: hit.studentId, fullName: hit.studentName };
      await openThread(target);
    }
  };

  useEffect(() => {
    if (!highlightId) return;
    const el = document.getElementById(`msg-${highlightId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [highlightId, messages]);

  const send = async () => {
    if (!text.trim() || !active) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/family/messages/${active.studentId}`, { content: text.trim() });
      setMessages(prev => [...prev, res.data.message]);
      setText('');
      loadThreads(true);
    } catch (e) {
      setError(e?.response?.data?.error || 'Message could not be sent.');
    }
    setBusy(false);
  };

  const sendVoice = async (formData) => {
    const res = await api.post(`/family/voice/${active.studentId}`, formData);
    setMessages(prev => [...prev, res.data.message]);
    loadThreads(true);
  };

  const unreadTotal = threads.reduce((total, thread) => total + (thread.unread || 0), 0);

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Family conversations</span>
          <h1 className="pm-title">Messages</h1>
          <p className="pm-subtitle">
            Talk directly with the school about your children. Replies arrive here in real time,
            and every conversation stays tied to the child it is about.
          </p>
          {active && (
            <div className="pm-chips">
              <span className="pm-chip is-accent"><Icon name="user" size={13} />{active.fullName}</span>
              <span className="pm-chip">Grade {active.grade ?? '--'}{active.section ? ` - ${active.section}` : ''}</span>
              <span className="pm-chip">{messages.length} message{messages.length === 1 ? '' : 's'}</span>
            </div>
          )}
        </div>
      </section>

      <div className="pm-stat-grid">
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="chat" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{threads.length}</span>
            <span className="pm-stat-label">Conversations</span>
            <span className="pm-stat-hint">One thread per child</span>
          </div>
        </div>
        <div className={`pm-stat ${unreadTotal ? 'pm-tone-amber' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name={unreadTotal ? 'bell' : 'checkCircle'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{unreadTotal}</span>
            <span className="pm-stat-label">Unread</span>
            <span className="pm-stat-hint">{unreadTotal ? 'Waiting for you' : 'You are up to date'}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="user" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value" style={{ fontSize: 20 }}>{active?.fullName || 'Select'}</span>
            <span className="pm-stat-label">Open conversation</span>
            <span className="pm-stat-hint">{active ? 'On screen now' : 'Choose a thread below'}</span>
          </div>
        </div>
      </div>

      {error && <div className="pm-alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}

      <div className="fp-split fp-messaging">
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Inbox</span>
              <h2 className="pm-panel-title">Your threads</h2>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={loadThreads} disabled={threadsLoading}>
              <Icon name="refresh" size={13} /> Refresh
            </button>
          </div>

          <FamilySearch onPick={jumpToHit} />

          {threadsLoading ? (
            <div className="pm-skeleton" style={{ height: 92, marginTop: 12 }} />
          ) : threads.length === 0 ? (
            <div className="pm-empty" style={{ marginTop: 12 }}>
              <span className="pm-empty-icon"><Icon name="inbox" size={18} /></span>
              <div>
                <strong>No conversations yet</strong>
                <p>Messages from your child's school will appear here.</p>
              </div>
            </div>
          ) : (
            <div className="fp-thread-list" style={{ marginTop: 10 }}>
              {threads.map(t => (
                <button
                  key={t.studentId}
                  type="button"
                  className={`fp-thread${active && active.studentId === t.studentId ? ' is-active' : ''}`}
                  onClick={() => openThread(t)}
                >
                  <span className="fp-thread-avatar">{(t.fullName || '?')[0]?.toUpperCase()}</span>
                  <span className="fp-thread-main">
                    <span className="fp-thread-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {t.fullName}
                      {t.unread > 0 && <span className="fp-badge" style={{ marginLeft: 'auto' }}>{t.unread}</span>}
                    </span>
                    <span className="fp-thread-sub" style={{ display: 'block' }}>
                      Grade {t.grade ?? '--'}{t.section ? ` - ${t.section}` : ''}
                    </span>
                    <span className="fp-thread-preview" style={{ display: 'block' }}>
                      {previewOf(t).slice(0, 72)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="pm-panel fp-conversation">
          {!active ? (
            <div className="fp-empty">
              <div className="fp-empty-icon" aria-hidden="true"><Icon name="chat" size={24} /></div>
              <div className="fp-empty-title">Choose a conversation</div>
              <div className="fp-empty-hint">
                Select a child on the left to read the conversation with the school and send a reply.
              </div>
            </div>
          ) : (
            <>
              <div className="pm-panel-head" style={{ marginBottom: 10 }}>
                <div className="fp-child-head">
                  <div className="fp-child-avatar">{(active.fullName || '?')[0]?.toUpperCase()}</div>
                  <div>
                    <h2 className="pm-panel-title">{active.fullName}</h2>
                    <p className="pm-muted">
                      Grade {active.grade ?? '--'}{active.section ? ` - Section ${active.section}` : ''}
                      {active.studentId ? ` - ${active.studentId}` : ''}
                    </p>
                  </div>
                </div>
                <span className="pm-badge blue"><Icon name="shield" size={11} />School only</span>
              </div>

              <div className="fp-chat">
                {messagesLoading ? (
                  <div className="pm-skeleton" style={{ height: 120 }} />
                ) : messages.length === 0 ? (
                  <div className="pm-empty">
                    <span className="pm-empty-icon"><Icon name="chat" size={18} /></span>
                    <div>
                      <strong>No messages yet</strong>
                      <p>Send the first message to start the conversation with the school.</p>
                    </div>
                  </div>
                ) : messages.map((m, i) => {
                  const mine = m.senderType === 'parent';
                  const lit = highlightId && (m._id || `i${i}`) === highlightId;
                  return (
                    <div
                      key={m._id || i}
                      id={`msg-${m._id || `i${i}`}`}
                      className={`fp-bubble-row${mine ? ' is-mine' : ''}`}
                    >
                      <div
                        className="fp-bubble"
                        style={{ boxShadow: lit ? '0 0 0 2px var(--primary)' : 'none', transition: 'box-shadow .2s' }}
                      >
                        <div className="fp-bubble-meta">
                          {m.senderName || m.senderType} - {timeOf(m.createdAt)}
                        </div>
                        {m.isVoice ? (
                          <VoicePlayer src={m.filePath || ''} durationSeconds={m.duration} mine={mine} />
                        ) : (
                          <div className="fp-bubble-text">{m.content}</div>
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
                  placeholder="Write a message to the school..."
                  disabled={busy}
                  aria-label="Message the school"
                />
                <VoiceRecorder onSend={sendVoice} disabled={!active} />
                <button className="btn btn-primary" onClick={send} disabled={busy || !text.trim()}>
                  <Icon name="send" size={15} /> {busy ? 'Sending...' : 'Send'}
                </button>
              </div>
              <div className="fp-composer-note">
                Messages are visible to you, the school and your child. Keep them factual and school-related.
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
