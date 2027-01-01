import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import api, { WS_URL } from '../../api';
import Icon from '../../components/Icon';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import '../pages.css';
import '../../components/premium.css';
import '../parent/familyPortal.css';
import './familyChat.css';

function initials(text = '') {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || '?';
}

function fmtTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function shortWhen(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return fmtTime(value);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function previewOf(thread) {
  if (!thread?.last) return 'No messages yet';
  if (thread.last.isVoice) return 'Voice note';
  return thread.last.content || 'No messages yet';
}

function threadKey(thread) {
  return thread?.threadId || thread?.studentId || '';
}

function metaOf(family) {
  if (!family) return '';
  return [
    family.studentId,
    `Grade ${family.grade ?? '--'}`,
    family.section ? `Section ${family.section}` : ''
  ].filter(Boolean).join(' · ');
}

export default function FamilyChat() {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const portalPath = location.pathname.replace(/\/chat\/?$/, '') || '/';

  const [threads, setThreads] = useState([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [sideCollapsed, setSideCollapsed] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);
  const [filter, setFilter] = useState('');

  const bottomRef = useRef(null);
  const activeRef = useRef(null);

  const notify = (text, error = false) => {
    setNotice(text);
    setNoticeError(error);
  };

  const loadThreads = useCallback(async (quiet = false) => {
    if (!quiet) setThreadsLoading(true);
    try {
      const res = await api.get('/family/staff/threads');
      const next = res.data.threads || [];
      setThreads(activeRef.current
        ? next.map((thread) => (
          threadKey(thread) === activeRef.current
            ? { ...thread, unread: 0 }
            : thread
        ))
        : next);
    } catch (err) {
      if (!quiet) notify(err.response?.data?.error || 'Failed to load your family threads.', true);
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  const openThread = async (thread) => {
    const key = threadKey(thread);
    if (!key) return;
    activeRef.current = key;
    if (searchParams.get('thread') !== key) setSearchParams({ thread: key }, { replace: true });
    setActive(thread);
    setMessages([]);
    setMessagesLoading(true);
    notify('');
    setThreads((prev) => prev.map((row) => (
      threadKey(row) === key ? { ...row, unread: 0 } : row
    )));
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 900px)').matches) {
      setSideCollapsed(true);
    }
    try {
      const res = await api.get(`/family/staff/messages/${key}`);
      if (res.data.thread) setActive(res.data.thread);
      setMessages(res.data.messages || []);
    } catch (err) {
      notify(err.response?.data?.error || 'Failed to load this conversation.', true);
    } finally {
      setMessagesLoading(false);
    }
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages]);

  // Arriving from the portal with ?thread=… opens that family straight away.
  // The key may be a thread id (new) or a student id (legacy inbox); if the
  // list has not loaded yet we wait rather than open the wrong row.
  const requested = searchParams.get('thread') || '';
  useEffect(() => {
    if (!requested || threadsLoading) return;
    if (activeRef.current === requested) return;
    const match = threads.find((thread) => (
      threadKey(thread) === requested || String(thread.studentId) === requested
    ));
    if (match) openThread(match);
    else openThread({ studentId: requested });
    // openThread is stable enough for this one-shot deep link; adding it would
    // re-run on every render because it closes over searchParams.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested, threads, threadsLoading]);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return undefined;

    let ws;
    let closed = false;
    let retry;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}&portal=admin`);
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
        const threadId = String(data.threadId || '');
        if (threadId && threadId === activeRef.current) {
          setMessages((current) => (
            current.some((message) => message._id === data.message._id)
              ? current
              : [...current, data.message]
          ));
          api.get(`/family/staff/messages/${threadId}`)
            .then((res) => {
              if (res.data.thread) setActive(res.data.thread);
              setMessages(res.data.messages || []);
            })
            .catch(() => {});
        }
        loadThreads(true);
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
  }, [loadThreads]);

  const send = async (event) => {
    event.preventDefault();
    if (!active || !content.trim() || sending) return;
    setSending(true);
    notify('');
    try {
      const res = await api.post(`/family/staff/messages/${threadKey(active)}`, {
        content: content.trim()
      });
      setMessages((prev) => [...prev, res.data.message]);
      setContent('');
      loadThreads(true);
    } catch (err) {
      notify(err.response?.data?.error || 'Failed to send message.', true);
    }
    setSending(false);
  };

  const sendVoice = async (formData) => {
    if (!active) return;
    try {
      const res = await api.post(`/family/staff/voice/${threadKey(active)}`, formData);
      setMessages((prev) => [...prev, res.data.message]);
      loadThreads(true);
    } catch (err) {
      notify(err.response?.data?.error || 'Failed to send the voice note.', true);
    }
  };

  const query = filter.trim().toLowerCase();
  const visibleThreads = query
    ? threads.filter((thread) => [
      thread.fullName,
      thread.studentId,
      thread.staffName,
      thread.section
    ].filter(Boolean).join(' ').toLowerCase().includes(query))
    : threads;
  const unreadTotal = threads.reduce((total, thread) => total + (thread.unread || 0), 0);

  return (
    <div className="pm-page fade-in fc-page">
      <header className="fc-head">
        <div className="fc-head-copy">
          <Link to={portalPath} className="fc-back">
            <Icon name="chevronLeft" size={14} /> Family portal
          </Link>
          <h1 className="fc-title">Family conversations</h1>
          <p className="fc-sub">
            Families choose the school authority they want to speak with. Only the selected
            staff member sees the thread; replies arrive here in real time.
          </p>
        </div>
        <div className="fc-head-actions">
          <div className={`fc-head-stat${unreadTotal ? ' is-alert' : ''}`}>
            <b>{unreadTotal}</b>
            <span>Unread</span>
          </div>
          <div className="fc-head-stat">
            <b>{threads.length}</b>
            <span>Threads</span>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => loadThreads()}
            disabled={threadsLoading}
          >
            <Icon name="refresh" size={14} /> Refresh
          </button>
        </div>
      </header>

      {notice && (
        <div className={`alert ${noticeError ? 'alert-error' : 'alert-info'}`}>{notice}</div>
      )}

      <div className={`fc-shell${sideCollapsed ? ' is-side-collapsed' : ''}`}>
        <aside className="fc-side" aria-hidden={sideCollapsed || undefined}>
          <div className="fc-side-head">
            <div>
              <span className="fc-kicker">Inbox</span>
              <h2 className="fc-side-title">Your family threads</h2>
              <p className="fc-side-sub">Families who selected you appear here.</p>
            </div>
            <button
              type="button"
              className="fc-icon-btn"
              onClick={() => setSideCollapsed(true)}
              aria-label="Collapse family threads"
              title="Collapse family threads"
            >
              <Icon name="chevronsLeft" size={17} />
            </button>
          </div>

          <div className="fc-search">
            <div className="fc-search-field">
              <Icon name="search" size={16} />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter your families."
                aria-label="Filter family threads"
              />
              {filter && (
                <button
                  type="button"
                  className="fc-search-clear"
                  onClick={() => setFilter('')}
                  aria-label="Clear family filter"
                >
                  x
                </button>
              )}
            </div>
          </div>

          {threadsLoading ? (
            <div className="fc-skeletons">
              <span />
              <span />
              <span />
            </div>
          ) : visibleThreads.length === 0 ? (
            <div className="fc-side-empty">
              <span className="fc-empty-icon"><Icon name="inbox" size={20} /></span>
              <strong>{threads.length ? 'No matching threads' : 'No family threads yet'}</strong>
              <span>
                {threads.length
                  ? 'Try a different family name.'
                  : 'A family starts the thread by choosing you from their Family Portal.'}
              </span>
            </div>
          ) : (
            <div className="fc-thread-list">
              {visibleThreads.map((thread) => (
                <button
                  key={threadKey(thread)}
                  type="button"
                  className={`fc-thread${threadKey(active) === threadKey(thread) ? ' is-active' : ''}`}
                  onClick={() => openThread(thread)}
                >
                  <span className="fc-avatar">{initials(thread.fullName || thread.studentId)}</span>
                  <span className="fc-thread-main">
                    <span className="fc-thread-row">
                      <strong>{thread.fullName || thread.studentId}</strong>
                      <span className="fc-thread-time">{shortWhen(thread.last?.createdAt)}</span>
                    </span>
                    <span className="fc-thread-meta">{metaOf(thread)}</span>
                    <span className="fc-thread-preview">{previewOf(thread)}</span>
                  </span>
                  {thread.unread > 0 && <span className="fc-badge">{thread.unread}</span>}
                </button>
              ))}
            </div>
          )}
        </aside>

        <section className="fc-main">
          <div className="fc-main-head">
            <div className="fc-person">
              {sideCollapsed && (
                <button
                  type="button"
                  className="fc-icon-btn"
                  onClick={() => setSideCollapsed(false)}
                  aria-label="Show family threads"
                  title="Show family threads"
                >
                  <Icon name="chevronsRight" size={17} />
                </button>
              )}
              {active ? (
                <>
                  <span className="fc-avatar fc-avatar-lg">{initials(active.fullName)}</span>
                  <div>
                    <h2 className="fc-person-name">{active.fullName || active.studentId}</h2>
                    <p className="fc-person-meta">{metaOf(active)}</p>
                  </div>
                </>
              ) : (
                <div>
                  <h2 className="fc-person-name">Conversation</h2>
                  <p className="fc-person-meta">Pick one of your family threads to begin.</p>
                </div>
              )}
            </div>
            {active && <span className="fc-live"><span />Private</span>}
          </div>

          {!active ? (
            <div className="fc-empty">
              <span className="fc-empty-icon"><Icon name="chat" size={24} /></span>
              <strong>No conversation selected</strong>
              <span>Only threads where the family selected you are shown on this page.</span>
            </div>
          ) : (
            <>
              <div className="fc-chat">
                {messagesLoading ? (
                  <div className="fc-skeletons fc-skeletons-chat">
                    <span />
                    <span />
                    <span />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="fc-empty">
                    <span className="fc-empty-icon"><Icon name="chat" size={22} /></span>
                    <strong>Start the conversation</strong>
                    <span>No messages in this family thread yet. Send the first one below.</span>
                  </div>
                ) : messages.map((message) => {
                  const mine = message.senderType === 'admin' || message.senderType === 'registrar';
                  return (
                    <div key={message._id} className={`fc-bubble-row${mine ? ' is-mine' : ''}`}>
                      <div className="fc-bubble">
                        <div className="fc-bubble-meta">
                          {message.senderName || message.senderType} · {fmtTime(message.createdAt)}
                        </div>
                        {message.isVoice ? (
                          <VoicePlayer
                            src={message.filePath || ''}
                            durationSeconds={message.durationSeconds || message.duration}
                            mine={mine}
                          />
                        ) : (
                          <div className="fc-bubble-text">{message.content || '--'}</div>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>

              <form className="fc-composer" onSubmit={send}>
                <input
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={`Write to ${active.fullName || 'this family'}.`}
                  aria-label="Reply to family"
                  disabled={sending}
                />
                <VoiceRecorder onSend={sendVoice} disabled={!active} />
                <button type="submit" className="btn btn-primary btn-sm" disabled={sending || !content.trim()}>
                  <Icon name="send" size={14} /> {sending ? 'Sending.' : 'Send'}
                </button>
              </form>
              <div className="fc-composer-note">
                This conversation is private to the family and you. Family-child messages stay in a separate category.
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
