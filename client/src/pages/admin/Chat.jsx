import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { WS_URL } from '../../api';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import MessageSearch from '../../components/MessageSearch';
import '../pages.css';

function initialsOf(name) {
  return (name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

function Avatar({ src, name, size = 36, online, showDot }) {
  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      {src ? (
        <img src={src} alt="" style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover' }} />
      ) : (
        <div style={{
          width: size, height: size, borderRadius: '50%',
          background: 'linear-gradient(135deg,var(--primary),var(--secondary))',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontWeight: 700, fontSize: size * 0.36, color: '#fff'
        }}>{initialsOf(name)}</div>
      )}
      {showDot && (
        <span style={{
          position: 'absolute', bottom: 1, right: 1, width: 10, height: 10,
          borderRadius: '50%', border: '2px solid var(--card-bg)',
          background: online ? '#22c55e' : '#ef4444'
        }} />
      )}
    </div>
  );
}

const POLICY_LABELS = {
  teacher: 'teachers',
  school_admin: 'the school office',
  student: 'students',
  parent: 'parents'
};
const labelFor = (c) => POLICY_LABELS[c] || String(c).replace('_', ' ');

const ROLE_LABEL = {
  admin: 'School Admin',
  registrar: 'Registrar',
  homeroom_teacher: 'Home-room Teacher',
  subject_teacher: 'Teacher'
};

export default function StaffChat() {
  const { session } = useAuth();
  const myId = session?.admin_id ? String(session.admin_id) : null;

  const [rooms, setRooms] = useState([]);
  const [activeRoom, setActiveRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [policy, setPolicy] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [highlightId, setHighlightId] = useState(null);

  const [showNew, setShowNew] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [contacts, setContacts] = useState([]);
  const [searching, setSearching] = useState(false);
  const [contactError, setContactError] = useState('');

  const wsRef = useRef(null);
  const pollRef = useRef(null);
  const reconnectRef = useRef(null);
  // Mirrors activeRoom so the socket callback can read the open room without
  // nesting setState inside a setState updater (which double-fires under
  // StrictMode) or tearing down the socket on every room switch.
  const activeRoomRef = useRef(null);
  const searchTimerRef = useRef(null);
  const endRef = useRef(null);
  // Set on unmount so the socket's onclose (which fires as we tear the component
  // down) cannot re-arm polling or schedule an endless reconnect after exit.
  const closedRef = useRef(false);

  const scrollToBottom = useCallback(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const fetchRooms = useCallback(async (silent = false) => {
    try {
      const res = await api.get('/chat/rooms', silent ? { silent: true } : undefined);
      setRooms(res.data.rooms || []);
      if (res.data.policy) setPolicy(res.data.policy);
      setError('');
    } catch  {
      if (!silent) setError('Could not load your conversations.');
    }
    setLoadingRooms(false);
  }, []);

  const fetchMessages = useCallback(async (roomId, silent = false) => {
    if (!silent) setLoadingMessages(true);
    try {
      const res = await api.get(`/chat/messages?roomId=${roomId}`, silent ? { silent: true } : undefined);
      setMessages(res.data.messages || []);
    } catch  {
      setMessages([]);
    }
    if (!silent) setLoadingMessages(false);
  }, []);

  useEffect(() => { fetchRooms(); }, [fetchRooms]);
  useEffect(() => { scrollToBottom(); }, [messages, scrollToBottom]);

  const startPolling = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(() => {
      fetchRooms(true);
      // Ref rather than a setActiveRoom updater: fetchMessages sets state, and
      // doing that inside another component's updater is impure (StrictMode can
      // run it twice).
      const room = activeRoomRef.current;
      if (room) fetchMessages(room._id, true);
    }, 4000);
  }, [fetchRooms, fetchMessages]);

  useEffect(() => {
    const connect = () => {
      const token = localStorage.getItem('token');
      if (!token) return;
      try {
        const ws = new WebSocket(`${WS_URL}?token=${token}&portal=admin`);
        wsRef.current = ws;
        ws.onopen = () => {
          setWsConnected(true);
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          if (reconnectRef.current) clearTimeout(reconnectRef.current);
        };
        ws.onclose = () => {
          if (closedRef.current) return;
          setWsConnected(false);
          startPolling();
          reconnectRef.current = setTimeout(connect, 5000);
        };
        ws.onerror = () => ws.close();
        ws.onmessage = (e) => {
          try {
            const d = JSON.parse(e.data);
            if (d.type === 'new_message') {
              if (activeRoomRef.current && d.roomId === activeRoomRef.current._id) {
                setMessages(prev => (prev.some(m => m._id === d.message._id) ? prev : [...prev, d.message]));
              }
              fetchRooms();
            } else if (d.type === 'user_status') {
              setRooms(prev => prev.map(r => (r.other?.id === d.userId ? { ...r, otherOnline: d.online } : r)));
            }
          } catch  {}
        };
      } catch  {
        if (closedRef.current) return;
        setWsConnected(false);
        startPolling();
      }
    };
    closedRef.current = false;
    connect();
    return () => {
      closedRef.current = true;
      if (wsRef.current) wsRef.current.close();
      if (pollRef.current) clearInterval(pollRef.current);
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
    };
  }, [fetchRooms, startPolling]);

  const selectRoom = (room) => {
    activeRoomRef.current = room;
    setActiveRoom(room);
    setMessages([]);
    setError('');
    setRooms(prev => prev.map(r => (r._id === room._id ? { ...r, unread: 0 } : r)));
    fetchMessages(room._id);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'join_room', roomId: room._id }));
    }
  };

  // A search result is opened in its own conversation, then scrolled to and
  // briefly outlined so the eye lands on the right bubble.
  const jumpToHit = useCallback(async (hit) => {
    setHighlightId(hit._id);
    const known = rooms.find(r => r._id === hit.roomId);
    if (!known) {
      try {
        const res = await api.get('/chat/rooms');
        const fresh = (res.data.rooms || []).find(r => r._id === hit.roomId);
        setRooms(res.data.rooms || []);
        if (!fresh) return;
        selectRoom(fresh);
      } catch  { return; }
    } else {
      selectRoom(known);
    }
  }, [rooms]);

  useEffect(() => {
    if (!highlightId) return;
    const el = document.getElementById(`msg-${highlightId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [highlightId, messages]);

  const sendMessage = async () => {    const content = input.trim();
    if (!content || !activeRoom) return;
    setInput('');
    const payload = { type: 'chat_message', roomId: activeRoom._id, content };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else {
      try {
        await api.post('/chat/message', { roomId: activeRoom._id, content });
        fetchMessages(activeRoom._id);
      } catch  {
        setInput(content);
        setError('Message could not be sent.');
      }
    }
  };

  const postMedia = async (mediaUrl, fileName, messageType, durationSeconds, fallbackText) => {
    if (!activeRoom) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'chat_message', roomId: activeRoom._id, content: fallbackText, mediaUrl, fileName, messageType, durationSeconds }));
    } else {
      await api.post('/chat/message', { roomId: activeRoom._id, content: fallbackText, mediaUrl, fileName, messageType, durationSeconds });
      fetchMessages(activeRoom._id);
    }
  };

  const sendVoice = async (formData) => {
    const res = await api.post('/chat/voice', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    await postMedia(res.data.mediaUrl, res.data.fileName, 'voice', res.data.durationSeconds, 'Voice message');
  };

  const handleFile = async (e) => {
    const file = e.target.files[0];
    if (!file || !activeRoom) return;
    setUploading(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.post('/chat/file', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      await postMedia(res.data.mediaUrl, res.data.fileName, res.data.messageType, 0, file.name);
    } catch (err) {
      setError(err.response?.data?.error || 'Attachment could not be sent.');
    }
    setUploading(false);
    e.target.value = '';
  };

  const searchContacts = (query) => {
    clearTimeout(searchTimerRef.current);
    setContactSearch(query);
    if (!query.trim()) { setContacts([]); setContactError(''); return; }
    setSearching(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await api.get(`/chat/contacts?query=${encodeURIComponent(query)}`);
        setContacts(res.data.contacts || []);
        if (res.data.policy) setPolicy(res.data.policy);
        setContactError('');
      } catch  {
        setContacts([]);
        setContactError('Could not load contacts.');
      }
      setSearching(false);
    }, 350);
  };

  const startConversation = async (contact) => {
    setContactError('');
    try {
      const res = await api.post('/chat/room/create', { targetUserType: contact.userType, targetId: contact.id });
      setShowNew(false);
      setContactSearch('');
      setContacts([]);
      await fetchRooms();
      if (res.data.roomId) {
        const list = (await api.get('/chat/rooms')).data.rooms || [];
        setRooms(list);
        const found = list.find(r => r._id === res.data.roomId);
        if (found) selectRoom(found);
      }
    } catch (err) {
      setContactError(err.response?.data?.error || 'Could not open that conversation.');
    }
  };

  const visible = rooms.filter(r => {
    if (!filter) return true;
    const who = r.other?.name || r.name || '';
    return who.toLowerCase().includes(filter.toLowerCase());
  });

  const totalUnread = rooms.reduce((n, r) => n + (r.unread || 0), 0);

  return (
    <div className="page fade-in" style={{ margin: '-8px -20px', display: 'flex', height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <aside style={{
        width: 330, background: 'rgba(15,23,42,.6)', borderRight: '1px solid var(--card-border)',
        display: 'flex', flexDirection: 'column', flexShrink: 0
      }}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--card-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <span style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>Messages</span>
            <span title={wsConnected ? 'Live' : 'Reconnecting…'} style={{
              width: 10, height: 10, borderRadius: '50%',
              background: wsConnected ? '#22c55e' : '#ef4444', flexShrink: 0
            }} />
            {totalUnread > 0 && <span className="tag tag-amber">{totalUnread} unread</span>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-primary btn-sm" onClick={() => setShowNew(true)} style={{ flexShrink: 0 }}>+ New</button>
            <input
              placeholder="Search conversations…"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
            />
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 6 }}>
          {loadingRooms ? <div className="spinner" style={{ marginTop: 24 }} />
            : visible.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                {filter ? 'No conversation matches that search.' : 'No conversations yet. Use “+ New” to start one.'}
              </div>
            ) : visible.map(room => (
              <div
                key={room._id}
                onClick={() => selectRoom(room)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                  borderRadius: 10, cursor: 'pointer', marginBottom: 2,
                  background: activeRoom?._id === room._id ? 'rgba(59,130,246,.15)' : 'transparent'
                }}
                onMouseEnter={e => { if (activeRoom?._id !== room._id) e.currentTarget.style.background = 'rgba(255,255,255,.04)'; }}
                onMouseLeave={e => { if (activeRoom?._id !== room._id) e.currentTarget.style.background = 'transparent'; }}
              >
                <Avatar src={room.other?.avatar} name={room.other?.name || room.name} size={40} online={room.otherOnline} showDot />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>
                      {room.other?.name || room.name}
                    </div>
                    {room.unread > 0 && (
                      <span style={{ background: 'var(--primary)', color: '#fff', fontSize: 10, fontWeight: 700, borderRadius: 10, padding: '1px 6px' }}>{room.unread}</span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {room.preview || 'No messages yet'}
                  </div>
                </div>
              </div>
            ))}
        </div>
      </aside>

      <section style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <MessageSearch
          roomId={activeRoom?._id}
          onPick={jumpToHit}
          placeholder={activeRoom ? `Search in conversation with ${activeRoom.other?.name || 'them'}…` : 'Search all your messages…'}
        />
        {!activeRoom ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 32, textAlign: 'center' }}>
            <div style={{ fontSize: 60 }}>💬</div>
            <h3 style={{ fontFamily: 'IBM Plex Sans', fontSize: 21 }}>Staff Messages</h3>
            <p className="text-muted" style={{ fontSize: 14, maxWidth: 420 }}>
              Talk to students, parents and colleagues. Everyone the school communication policy allows is listed when you start a new conversation.
            </p>
            <button className="btn btn-primary" onClick={() => setShowNew(true)}>Start a conversation</button>
            {policy && (
              <p className="text-muted" style={{ fontSize: 12 }}>
                You can message: {(policy.allowed || []).map(labelFor).join(', ')}.
              </p>
            )}
          </div>
        ) : (
          <>
            <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--card-border)', display: 'flex', alignItems: 'center', gap: 12 }}>
              <Avatar src={activeRoom.other?.avatar} name={activeRoom.other?.name || activeRoom.name} size={36} online={activeRoom.otherOnline} showDot />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{activeRoom.other?.name || activeRoom.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {activeRoom.other?.roleLabel || ROLE_LABEL[activeRoom.other?.role] || (activeRoom.otherOnline ? 'Online' : 'Offline')}
                </div>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {loadingMessages ? <div className="spinner" />
                : messages.length === 0 ? <div className="empty" style={{ margin: 'auto' }}>No messages in this conversation yet.</div>
                  : messages.map(msg => {
                    const mine = msg.senderType === 'admin' && String(msg.senderIdentifier) === myId;
                    const lit = highlightId && msg._id === highlightId;
                    return (
                      <div
                        key={msg._id}
                        id={`msg-${msg._id}`}
                        style={{
                          display: 'flex', flexDirection: mine ? 'row-reverse' : 'row', gap: 8, alignItems: 'flex-end',
                          borderRadius: 10,
                          boxShadow: lit ? '0 0 0 2px var(--primary)' : 'none',
                          transition: 'box-shadow .2s'
                        }}
                      >
                        {!mine && <Avatar src={msg.senderAvatar} name={msg.senderName} size={32} />}
                        <div style={{ maxWidth: '70%' }}>
                          {!mine && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 3, paddingLeft: 4 }}>{msg.senderName}</div>}
                          <div style={{
                            padding: '10px 14px',
                            borderRadius: mine ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                            background: mine ? 'linear-gradient(135deg, #6366f1, #a855f7)' : 'rgba(30,41,59,.9)',
                            border: mine ? 'none' : '1px solid var(--card-border)',
                            color: '#fff', fontSize: 14, lineHeight: 1.5, wordBreak: 'break-word'
                          }}>
                            {msg.messageType === 'voice' && !msg.isDeleted
                              ? <VoicePlayer src={msg.mediaUrl} durationSeconds={msg.durationSeconds} mine={mine} />
                              : <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>}
                            {msg.mediaUrl && msg.messageType !== 'voice' && (
                              /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(msg.mediaUrl)
                                ? <img src={msg.mediaUrl} alt="" style={{ maxWidth: 240, borderRadius: 8, marginTop: 6 }} />
                                : <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginTop: 6, color: '#fff', fontSize: 13, textDecoration: 'underline' }}>📎 {msg.fileName || 'Attachment'}</a>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, textAlign: mine ? 'right' : 'left' }}>
                            {msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
              {uploading && <div className="text-muted" style={{ fontSize: 12 }}>Uploading attachment…</div>}
              <div ref={endRef} />
            </div>

            {error && <div style={{ padding: '6px 20px', fontSize: 12, color: '#ef4444' }}>{error}</div>}

            <div style={{ padding: '10px 20px', borderTop: '1px solid var(--card-border)', display: 'flex', gap: 8, alignItems: 'center' }}>
              <label style={{ cursor: 'pointer', fontSize: 20, flexShrink: 0 }} title="Attach a file">
                📎
                <input type="file" onChange={handleFile} style={{ display: 'none' }} />
              </label>
              <input
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
                placeholder="Write a message…"
                style={{ flex: 1 }}
              />
              <VoiceRecorder onSend={sendVoice} disabled={!activeRoom} />
              <button className="btn btn-primary btn-sm" onClick={sendMessage} disabled={!input.trim()}>Send</button>
            </div>
          </>
        )}
      </section>

      {showNew && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowNew(false)}>
          <div className="glass" style={{ width: 440, maxWidth: '100%', maxHeight: '80vh', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans', marginBottom: 0 }}>New Conversation</h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
              Search students, parents or colleagues. Only people the communication policy allows are shown.
            </p>
            <input
              placeholder="Search by name or ID…"
              value={contactSearch}
              onChange={e => searchContacts(e.target.value)}
              autoFocus
            />
            <div style={{ maxHeight: 320, overflowY: 'auto' }}>
              {searching && <div className="spinner" style={{ margin: 16 }} />}
              {!searching && contactError && <div style={{ textAlign: 'center', color: '#ef4444', padding: 20, fontSize: 13 }}>{contactError}</div>}
              {!searching && !contactError && contacts.length === 0 && contactSearch && (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20, fontSize: 13 }}>No one matched that search.</div>
              )}
              {!searching && !contactSearch && (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20, fontSize: 13 }}>Type a name to begin.</div>
              )}
              {contacts.map(c => (
                <div
                  key={`${c.userType}:${c.id}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 8px', borderRadius: 8, borderBottom: '1px solid rgba(255,255,255,.05)' }}
                >
                  <Avatar src={c.avatar} name={c.name} size={36} online={c.online} showDot />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {c.roleLabel || ROLE_LABEL[c.role] || c.userType}
                      {c.subtitle ? ` · ${c.subtitle}` : ''}
                    </div>
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => startConversation(c)}>Message</button>
                </div>
              ))}
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowNew(false)} style={{ alignSelf: 'flex-end' }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
