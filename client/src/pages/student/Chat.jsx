import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api, { WS_URL } from '../../api';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import MessageSearch from '../../components/MessageSearch';
import '../pages.css';

function Avatar({ src, name, size = 36, online, showDot }) {
  const initials = (name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      {src ? (
        <img src={src} alt="" style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover' }} />
      ) : (
        <div style={{ width: size, height: size, borderRadius: '50%', background: 'linear-gradient(135deg,var(--primary),var(--secondary))', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: size * 0.38, color: '#fff' }}>{initials}</div>
      )}
      {showDot && (
        <span style={{ position: 'absolute', bottom: 1, right: 1, width: 10, height: 10, borderRadius: '50%', border: '2px solid var(--card-bg)', background: online ? '#22c55e' : '#ef4444' }} />
      )}
    </div>
  );
}

function linkify(text) {
  if (!text) return null;
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((part, i) => {
    if (/^https?:\/\//.test(part)) {
      return <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>{part}</a>;
    }
    return part;
  });
}

const ENGLISH_REGEX = /^[\x20-\x7E\s]+$/;

function isEnglish(text) {
  return ENGLISH_REGEX.test(text);
}

const POLICY_LABELS = { teacher: 'teachers', school_admin: 'the school office', student: 'students', parent: 'parents' };
function labelForPolicy(column) {
  return POLICY_LABELS[column] || column.replace('_', ' ');
}

function ChatContent() {
  const { session } = useAuth();
  const myId = session?.student_id;
  const [rooms, setRooms] = useState([]);
  const [activeRoom, setActiveRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [typingUser, setTypingUser] = useState(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [showNewChat, setShowNewChat] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [contacts, setContacts] = useState([]);
  const [searching, setSearching] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [policy, setPolicy] = useState(null);
  const [showEditModal, setShowEditModal] = useState(null);
  const [editContent, setEditContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [translatingId, setTranslatingId] = useState(null);
  const [translatedText, setTranslatedText] = useState({});
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState('group');
  const [groupDesc, setGroupDesc] = useState('');
  const [groupPublic, setGroupPublic] = useState(false);
  const [onlineStatus, setOnlineStatus] = useState({});
  const [highlightId, setHighlightId] = useState(null);

  const wsRef = useRef(null);
  const pollRef = useRef(null);
  const messagesEndRef = useRef(null);
  const searchTimerRef = useRef(null);
  const typingTimerRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  // Set on unmount so the socket's onclose (which fires as we tear the component
  // down) cannot re-arm polling or schedule an endless reconnect after exit.
  const closedRef = useRef(false);
  // Mirrors activeRoom for the socket callback.
  //
  // The socket is opened once in an effect with no dependencies, so anything it
  // closes over is frozen at the first render -- where activeRoom is still null.
  // That made `if (activeRoom && data.roomId === activeRoom._id)` permanently
  // false, so live messages were dropped on the floor and only appeared after a
  // refresh re-ran fetchMessages. Reading the ref keeps the filter live without
  // tearing the socket down every time the open room changes.
  const activeRoomRef = useRef(null);
  // The payload of the most recent socket send, kept so a rejection frame can be
  // retried over REST without the text having to survive in component state.
  const lastSentRef = useRef(null);

  // REST is the authoritative path; the socket is the fast path. When the socket
  // refuses a message we replay it here so nothing is lost, then refetch so the
  // list matches the database rather than trusting the local append.
  const retryOverRest = async (roomId, payload) => {
    if (!payload) return;
    // Only ever replay a payload that belongs to the room being retried. A stale
    // ref from another conversation would post the message to the wrong room.
    if (payload.roomId && payload.roomId !== roomId) return;
    try {
      await api.post('/chat/message', payload);
      fetchMessages(roomId);
    } catch (err) {
      alert(err.response?.data?.error || 'Message could not be sent.');
      // Put the text back so a failed send is not silently discarded.
      setInput(prev => (prev ? prev : payload.content || ''));
    } finally {
      lastSentRef.current = null;
    }
  };

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const fetchRooms = async (silent = false) => {
    try {
      const res = await api.get('/chat/rooms', silent ? { silent: true } : undefined);
      setRooms(res.data.rooms || []);
      if (res.data.policy) setPolicy(res.data.policy);
    } catch  {}
    setLoadingRooms(false);
  };

  const fetchMessages = async (roomId, silent = false) => {
    if (!silent) setLoadingMessages(true);
    try {
      const res = await api.get(`/chat/messages?roomId=${roomId}`, silent ? { silent: true } : undefined);
      setMessages(res.data.messages || []);
    } catch  {
      setMessages([]);
    }
    if (!silent) setLoadingMessages(false);
  };

  useEffect(() => {
    fetchRooms();
  }, []);

  useEffect(() => {
    closedRef.current = false;
    connectWS();
    return () => {
      closedRef.current = true;
      if (wsRef.current) wsRef.current.close();
      if (pollRef.current) clearInterval(pollRef.current);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  // Opt-in tracing for realtime delivery problems. Set localStorage.chatDebug='1'
  // in the browser console, reload, then send a message: the log shows whether the
  // socket opened, which frames arrived, and which room the page considered active
  // at the time. Silent unless enabled, so it never floods a normal session.
  const chatDebug = (...args) => {
    if (localStorage.getItem('chatDebug') === '1') console.log('[chat]', ...args);
  };

  const connectWS = () => {
    const token = localStorage.getItem('token');
    if (!token) return;
    try {
      const ws = new WebSocket(`${WS_URL}?token=${token}&portal=student`);
      wsRef.current = ws;

ws.onopen = () => {
        chatDebug('socket open');
        setWsConnected(true);
        if (pollRef.current) clearInterval(pollRef.current);
        // Null it as well as clearing it: startPolling() bails out while pollRef is
        // truthy, so leaving the dead handle behind meant polling could never
        // restart after the socket had flapped even once.
        pollRef.current = null;
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      };

ws.onclose = () => {
        chatDebug('socket closed, falling back to polling');
        if (closedRef.current) return;
        setWsConnected(false);
        startPolling();
        reconnectTimerRef.current = setTimeout(connectWS, 4000);
      };

      ws.onerror = () => {
        ws.close();
      };

ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          // The active room is logged alongside every frame because a message that
          // arrives while this is null is the one case that gets silently dropped.
          chatDebug('frame', data.type, 'room=', data.roomId, 'activeRoom=', activeRoomRef.current?._id);
          handleWSMessage(data);
        } catch  {}
      };
    } catch  {
      if (closedRef.current) return;
      setWsConnected(false);
      startPolling();
      reconnectTimerRef.current = setTimeout(connectWS, 4000);
    }
  };

const startPolling = () => {
    if (pollRef.current) return;
    pollRef.current = setInterval(() => {
      // Ref, not state: this runs from the socket's onclose, so the state captured
      // here is whatever it was on the first render. Reading `activeRoom` left this
      // permanently null, so the fallback refreshed the room list but never the
      // open conversation -- which is why a dropped socket looked identical to a
      // working one.
      const room = activeRoomRef.current;
      if (room) fetchMessages(room._id, true);
      fetchRooms(true);
    }, 3000);
  };

const handleWSMessage = (data) => {
    // Read through the ref, not the state captured at first render -- see
    // activeRoomRef. `room` is the room currently on screen.
    const room = activeRoomRef.current;
    switch (data.type) {
      case 'new_message':
        if (room && data.roomId === room._id) {
          // The send succeeded, so the pending payload is spent. Leaving it set
          // would let a later unrelated error frame replay a message that has
          // already been delivered.
          if (lastSentRef.current && lastSentRef.current.roomId === data.roomId) {
            lastSentRef.current = null;
          }
          setMessages(prev => {
            if (prev.find(m => m._id === data.message._id)) return prev;
            return [...prev, data.message];
          });
        }
        fetchRooms();
        break;
      case 'typing':
        if (room && data.roomId === room._id) {
          setTypingUser(data.senderName || 'Someone');
          setTimeout(() => setTypingUser(null), 3000);
        }
        break;
      case 'user_status':
        setOnlineStatus(prev => ({ ...prev, [data.userId]: data.online }));
        break;
      case 'message_deleted':
        setMessages(prev => prev.map(m => m._id === data.msgId ? { ...m, isDeleted: true, content: '' } : m));
        break;
      case 'message_edited':
        setMessages(prev => prev.map(m => m._id === data.msgId ? { ...m, content: data.content, isEdited: true } : m));
        break;
      case 'room_cleared':
        if (room && data.roomId === room._id) setMessages([]);
        break;
      case 'chat_message_rejected':
      case 'error':
        // The server declined a socket send (not a participant, pair not allowed,
        // attachment not uploaded). Retry once over REST, which validates properly
        // and can report a real reason, so the typed text is never just lost.
        if (data.roomId && room && data.roomId === room._id) {
          retryOverRest(room._id, lastSentRef.current);
        }
        break;
    }
  };

  const selectRoom = (room) => {
    activeRoomRef.current = room;
    // A pending retry belongs to the room it was sent in; do not carry it across.
    lastSentRef.current = null;
    setActiveRoom(room);
    setMessages([]);
    setTypingUser(null);
    setTranslatedText({});
    // Opening the room clears its badge locally; the server marks it read too.
    setRooms(prev => prev.map(r => (r._id === room._id ? { ...r, unread: 0 } : r)));
    fetchMessages(room._id);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'join_room', roomId: room._id }));
    }
  };

  const sendMessage = async () => {
    const content = input.trim();
    if (!content || !activeRoom) return;
    if (!isEnglish(content)) {
      alert('Please type in English only.');
      return;
    }
    setInput('');
    const mediaUrl = null;
const payload = { type: 'chat_message', roomId: activeRoom._id, content, mediaUrl };

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      // Held so a rejection frame can replay this exact send over REST.
      lastSentRef.current = { roomId: activeRoom._id, content, mediaUrl };
      wsRef.current.send(JSON.stringify(payload));
    } else {
      try {
        await api.post('/chat/message', { roomId: activeRoom._id, content, mediaUrl });
        fetchMessages(activeRoom._id);
      } catch (err) {
        alert(err.response?.data?.error || 'Message could not be sent.');
        setInput(content);
      }
    }
  };

  const handleTyping = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN && activeRoom) {
      clearTimeout(typingTimerRef.current);
      wsRef.current.send(JSON.stringify({ type: 'typing', roomId: activeRoom._id }));
      typingTimerRef.current = setTimeout(() => {}, 2000);
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file || !activeRoom) return;
    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('roomId', activeRoom._id);
    try {
      const res = await api.post('/chat/file', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      const mediaUrl = res.data.mediaUrl || res.data.url;
      const content = file.name;
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'chat_message', roomId: activeRoom._id, content, mediaUrl }));
      } else {
        await api.post('/chat/message', { roomId: activeRoom._id, content, mediaUrl });
        fetchMessages(activeRoom._id);
      }
    } catch  {
      alert('File upload failed. Please try again.');
    }
    setUploading(false);
    e.target.value = '';
  };

  const jumpToHit = useCallback(async (hit) => {
    setHighlightId(hit._id);
    const known = rooms.find(r => r._id === hit.roomId);
    if (known) { selectRoom(known); return; }
    try {
      const res = await api.get('/chat/rooms');
      const list = res.data.rooms || [];
      setRooms(list);
      const fresh = list.find(r => r._id === hit.roomId);
      if (fresh) selectRoom(fresh);
    } catch  {}
  }, [rooms]);

  useEffect(() => {
    if (!highlightId) return;
    const el = document.getElementById(`msg-${highlightId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [highlightId, messages]);

  // Upload the recording, then post it as a voice message.
  const sendVoiceMessage = async (formData) => {
    const res = await api.post('/chat/voice', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    const { mediaUrl, fileName, messageType, durationSeconds } = res.data;
    const payload = {
      type: 'chat_message',
      roomId: activeRoom._id,
      content: 'Voice message',
      mediaUrl,
      fileName,
      messageType,
      durationSeconds
    };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else {
      await api.post('/chat/message', { roomId: activeRoom._id, content: 'Voice message', mediaUrl, fileName, messageType, durationSeconds });
      fetchMessages(activeRoom._id);
    }
  };

  const editMessage = async () => {
    if (!editContent.trim() || !showEditModal) return;
    if (!isEnglish(editContent)) {
      alert('Please type in English only.');
      return;
    }
    try {
      await api.post('/chat/actions', { action: 'edit', msgId: showEditModal._id, content: editContent });
      setMessages(prev => prev.map(m => m._id === showEditModal._id ? { ...m, content: editContent, isEdited: true } : m));
      setShowEditModal(null);
      setEditContent('');
    } catch  {}
  };

  const deleteMessage = async (msgId) => {
    if (!window.confirm('Delete this message for everyone?')) return;
    try {
      await api.post('/chat/actions', { action: 'delete', msgId });
      setMessages(prev => prev.map(m => m._id === msgId ? { ...m, isDeleted: true, content: '' } : m));
    } catch  {}
  };

  const clearRoom = async () => {
    if (!activeRoom) return;
    try {
      await api.post('/chat/actions', { action: 'clear_room', roomId: activeRoom._id });
      setMessages([]);
      setShowClearConfirm(false);
    } catch  {}
  };

  const translateMessage = async (msg) => {
    if (translatedText[msg._id]) {
      setTranslatedText(prev => {
        const next = { ...prev };
        delete next[msg._id];
        return next;
      });
      return;
    }
    setTranslatingId(msg._id);
    try {
      const res = await api.post('/translate', { text: msg.content, targetLang: 'am' });
      setTranslatedText(prev => ({ ...prev, [msg._id]: res.data.translated || res.data.text || 'Translation unavailable' }));
    } catch  {
      setTranslatedText(prev => ({ ...prev, [msg._id]: 'Translation failed' }));
    }
    setTranslatingId(null);
  };

  // Who this student may message. The list comes from the server, which builds
  // it from the communication matrix, so a classmate never appears here.
  const searchContactsDebounced = (query) => {
    clearTimeout(searchTimerRef.current);
    setContactSearch(query);
    if (!query.trim()) { setContacts([]); setContactsError(''); return; }
    setSearching(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await api.get(`/chat/contacts?query=${encodeURIComponent(query)}`);
        setContacts(res.data.contacts || []);
        if (res.data.policy) setPolicy(res.data.policy);
        setContactsError('');
      } catch  {
        setContacts([]);
        setContactsError('Could not load your contacts.');
      }
      setSearching(false);
    }, 350);
  };

  const startNewChat = async (contact) => {
    try {
      const res = await api.post('/chat/room/create', {
        targetUserType: contact.userType,
        targetId: contact.id
      });
      setShowNewChat(false);
      setContactSearch('');
      setContacts([]);
      await fetchRooms();
      const roomId = res.data.roomId;
      if (roomId) {
        const res2 = await api.get('/chat/rooms');
        const list = res2.data.rooms || [];
        setRooms(list);
        const newRoom = list.find(r => r._id === roomId);
        if (newRoom) selectRoom(newRoom);
      }
    } catch (e) {
      setContactsError(e?.response?.data?.error || 'Could not open that conversation.');
    }
  };

  const [groupError, setGroupError] = useState('');

  const createGroup = async () => {
    if (!groupName.trim()) return;
    setGroupError('');
    try {
      await api.post('/chat/group', { action: 'create', name: groupName, type: groupType, description: groupDesc, isPublic: groupPublic });
      setShowGroupModal(false);
      setGroupName('');
      setGroupDesc('');
      setGroupPublic(false);
      fetchRooms();
    } catch (e) {
      setGroupError(e?.response?.data?.error || 'Could not create the group.');
    }
  };

  const filteredRooms = rooms.filter(r => {
    if (!searchFilter) return true;
    const name = (r.name || r.other?.name || '').toLowerCase();
    return name.includes(searchFilter.toLowerCase());
  });

  const renderMedia = (url, fileName) => {
    if (!url) return null;
    if (/\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url)) {
      return <img src={url} alt={fileName || ''} style={{ maxWidth: 260, maxHeight: 260, borderRadius: 8, marginTop: 6 }} />;
    }
    if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) {
      return <video src={url} controls style={{ maxWidth: 260, borderRadius: 8, marginTop: 6 }} />;
    }
    if (/\.(mp3|wav|ogg)(\?|$)/i.test(url)) {
      return <audio src={url} controls style={{ maxWidth: 260, marginTop: 6 }} />;
    }
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'rgba(59,130,246,.12)', borderRadius: 8, marginTop: 6, fontSize: 13, color: 'var(--primary)' }}>
        📎 {fileName || 'Download file'}
      </a>
    );
  };

  const sidebar = (
    <div style={{ width: sidebarCollapsed ? 70 : 340, background: 'rgba(15,23,42,.95)', borderRight: '1px solid var(--card-border)', display: 'flex', flexDirection: 'column', flexShrink: 0, transition: 'width .3s', overflow: 'hidden', height: 'calc(100vh - 56px)' }}>
      <div style={{ padding: sidebarCollapsed ? '12px 8px' : '12px 16px', borderBottom: '1px solid var(--card-border)', display: 'flex', alignItems: 'center', gap: 8 }}>
        <button onClick={() => setSidebarCollapsed(p => !p)} style={{ background: 'none', border: 'none', color: 'var(--text-main)', fontSize: 20, padding: 4, cursor: 'pointer', flexShrink: 0 }}>☰</button>
        {!sidebarCollapsed && (
          <>
            <span style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>Conversations</span>
            <span title={wsConnected ? 'Connected' : 'Disconnected'} style={{ width: 10, height: 10, borderRadius: '50%', background: wsConnected ? '#22c55e' : '#ef4444', boxShadow: wsConnected ? '0 0 8px #22c55e' : '0 0 8px #ef4444', flexShrink: 0 }} />
          </>
        )}
      </div>
      {!sidebarCollapsed && !wsConnected && (
        <div style={{ padding: '6px 16px', background: 'rgba(239,68,68,.12)', fontSize: 11, color: '#ef4444', textAlign: 'center' }}>Disconnected (HTTP Fallback Active)</div>
      )}
      {!sidebarCollapsed && (
        <div style={{ padding: '8px 16px', display: 'flex', gap: 8 }}>
          <button onClick={() => setShowNewChat(true)} className="btn btn-primary btn-sm" style={{ flexShrink: 0 }}>+</button>
          <button onClick={() => setShowGroupModal(true)} className="btn btn-ghost btn-sm" style={{ flexShrink: 0, fontSize: 12 }}>Group</button>
          <input placeholder="Search..." value={searchFilter} onChange={e => setSearchFilter(e.target.value)} style={{ flex: 1, padding: '6px 10px', fontSize: 13 }} />
        </div>
      )}
      <div style={{ flex: 1, overflowY: 'auto', padding: sidebarCollapsed ? '8px 4px' : '4px 8px' }}>
        {loadingRooms ? (
          <div className="spinner" style={{ marginTop: 24 }} />
        ) : filteredRooms.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
            {sidebarCollapsed ? '...' : 'No conversations yet.'}
          </div>
        ) : (
          filteredRooms.map(room => {
            const isOnline = onlineStatus[room.other?.id] ?? room.otherOnline;
            return (
              <div key={room._id} onClick={() => selectRoom(room)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: sidebarCollapsed ? '10px 4px' : '10px 12px', borderRadius: 10, cursor: 'pointer', background: activeRoom?._id === room._id ? 'rgba(59,130,246,.15)' : 'transparent', marginBottom: 2, transition: 'background .15s' }}
                onMouseEnter={e => { if (activeRoom?._id !== room._id) e.currentTarget.style.background = 'rgba(255,255,255,.04)'; }}
                onMouseLeave={e => { if (activeRoom?._id !== room._id) e.currentTarget.style.background = 'transparent'; }}>
                <Avatar src={room.other?.avatar} name={room.other?.name || room.name} size={sidebarCollapsed ? 32 : 40} online={isOnline} showDot />
                {!sidebarCollapsed && (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>{room.other?.name || room.name}</div>
                      {room.unread > 0 && (
                        <span style={{ background: 'var(--primary)', color: '#fff', fontSize: 10, fontWeight: 700, borderRadius: 10, padding: '1px 6px', flexShrink: 0 }}>{room.unread}</span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{room.preview || 'Click to view messages'}</div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const mainChat = (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: 'calc(100vh - 56px)' }}>
      <MessageSearch
        roomId={activeRoom?._id}
        onPick={jumpToHit}
        placeholder={activeRoom ? `Search in this conversation…` : 'Search your messages…'}
      />
      {!activeRoom ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, padding: 32, textAlign: 'center' }}>
          <div style={{ fontSize: 64 }}>💬</div>
          <h3 style={{ fontFamily: 'IBM Plex Sans', fontSize: 22 }}>Message Your Teachers</h3>
          <p className="text-muted" style={{ fontSize: 14, maxWidth: 380 }}>
            Open a conversation with a teacher or the school office using the + button.
            Students cannot message other students.
          </p>
          <button className="btn btn-primary" style={{ marginTop: 4 }} onClick={() => setShowNewChat(true)}>Start a conversation</button>
          {policy && (
            <p className="text-muted" style={{ fontSize: 12, maxWidth: 380 }}>
              You can currently message: {(policy.allowed || []).map(labelForPolicy).join(', ')}.
            </p>
          )}
          <Link to="/student/community-policy" style={{ display: 'inline-block', padding: '10px 16px', background: 'rgba(239,68,68,.12)', border: '1px solid rgba(239,68,68,.3)', borderRadius: 10, color: '#ef4444', fontSize: 13, fontWeight: 600, marginTop: 12, textDecoration: 'none' }}>
            ⚠️ Community Guidelines — Read Before Chatting
          </Link>
          <p className="text-muted" style={{ fontSize: 12, marginTop: 8, maxWidth: 320 }}>All messages are monitored by an AI Moderator for safety and compliance.</p>
        </div>
      ) : (
        <>
          <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--card-border)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <Avatar src={activeRoom.other?.avatar} name={activeRoom.other?.name} size={36} online={onlineStatus[activeRoom.other?.id] ?? activeRoom.otherOnline} showDot />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 15 }}>{activeRoom.other?.name || activeRoom.name}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{(onlineStatus[activeRoom.other?.id] ?? activeRoom.otherOnline) ? 'Online' : 'Offline'}</div>
            </div>
            <button className="btn btn-ghost btn-sm" style={{ color: '#ef4444' }} onClick={() => setShowClearConfirm(true)}>Clear Chat</button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {loadingMessages ? (
              <div className="spinner" />
            ) : (
              messages.map(msg => {
                const isMine = msg.senderType === 'student' && (msg.senderIdentifier === myId || msg.senderIdentifier === String(myId));
                return (
                  <div
                    key={msg._id}
                    id={`msg-${msg._id}`}
                    style={{
                      display: 'flex', flexDirection: isMine ? 'row-reverse' : 'row', gap: 8, alignItems: 'flex-end',
                      borderRadius: 10,
                      boxShadow: highlightId && msg._id === highlightId ? '0 0 0 2px var(--primary)' : 'none',
                      transition: 'box-shadow .2s'
                    }}
                  >
                    {!isMine && <Avatar src={msg.senderAvatar} name={msg.senderName} size={32} />}
                    <div style={{ maxWidth: '70%' }}>
                      {!isMine && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 3, paddingLeft: 4 }}>{msg.senderName}</div>}
                      <div style={{ position: 'relative' }}>
                        <div style={{
                          padding: '10px 14px', borderRadius: isMine ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                          background: isMine ? 'linear-gradient(135deg, #6366f1, #a855f7)' : 'rgba(30,41,59,.9)',
                          border: isMine ? 'none' : '1px solid var(--card-border)',
                          fontSize: 14, lineHeight: 1.5, wordBreak: 'break-word', color: '#fff'
                        }}>
                          {msg.isDeleted ? (
                            <em style={{ color: 'var(--text-muted)', fontSize: 13 }}>[Message deleted]</em>
                          ) : msg.isFlagged && !isMine ? (
                            <em style={{ color: '#ef4444', fontSize: 13 }}>[Message hidden by AI Moderator]</em>
                          ) : (
                            <>
                              {msg.messageType === 'voice' && !msg.isDeleted ? (
                                <div style={{ marginTop: 4 }}>
                                  <VoicePlayer src={msg.mediaUrl} durationSeconds={msg.durationSeconds} mine={isMine} />
                                </div>
                              ) : (
                                <div style={{ whiteSpace: 'pre-wrap' }}>{linkify(msg.content)}</div>
                              )}
                              {msg.mediaUrl && msg.messageType !== 'voice' && renderMedia(msg.mediaUrl, msg.fileName)}
                              {msg.isEdited && <span style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', marginLeft: 4 }}>(edited)</span>}
                            </>
                          )}
                        </div>
                        {!msg.isDeleted && !msg.isFlagged && msg.content && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 3, paddingLeft: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                            <button onClick={() => translateMessage(msg)} style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: 11, cursor: 'pointer', padding: 0 }}>{translatingId === msg._id ? '...' : translatedText[msg._id] ? 'Hide' : 'Translate'}</button>
                            {isMine && (
                              <>
                                <button onClick={() => { setShowEditModal(msg); setEditContent(msg.content); }} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 11, cursor: 'pointer', padding: 0 }}>Edit</button>
                                <button onClick={() => deleteMessage(msg._id)} style={{ background: 'none', border: 'none', color: '#ef4444', fontSize: 11, cursor: 'pointer', padding: 0 }}>Delete</button>
                              </>
                            )}
                          </div>
                        )}
                        {translatedText[msg._id] && (
                          <div style={{ marginTop: 4, padding: '6px 10px', background: 'rgba(139,92,246,.15)', borderRadius: 8, fontSize: 13, color: 'var(--secondary)', fontStyle: 'italic' }}>{translatedText[msg._id]}</div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {uploading && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <div style={{ padding: '10px 14px', borderRadius: '14px 14px 14px 4px', background: 'rgba(30,41,59,.9)', border: '1px solid var(--card-border)', fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>Uploading...</div>
              </div>
            )}
            {typingUser && (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', paddingLeft: 4 }}>{typingUser} is typing...</div>
            )}
            <div ref={messagesEndRef} />
          </div>
          <div style={{ padding: '10px 20px', borderTop: '1px solid var(--card-border)', display: 'flex', gap: 8, alignItems: 'center' }}>
            <label style={{ cursor: 'pointer', fontSize: 20, flexShrink: 0 }}>📎
              <input type="file" onChange={handleFileUpload} style={{ display: 'none' }} />
            </label>
            <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }} onInput={handleTyping} placeholder="Type in English..." style={{ flex: 1 }} />
            <VoiceRecorder onSend={sendVoiceMessage} disabled={!activeRoom} />
            <button className="btn btn-primary btn-sm" onClick={sendMessage} disabled={!input.trim()}>Send</button>
          </div>
        </>
      )}
    </div>
  );

  return (
    <div style={{ display: 'flex', height: 'calc(100vh - 56px)', overflow: 'hidden', margin: '-8px -20px' }}>
      {sidebar}
      {mainChat}

      {showNewChat && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowNewChat(false)}>
          <div className="glass" style={{ width: 420, maxWidth: '100%', maxHeight: '80vh', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans', marginBottom: 4 }}>New Conversation</h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
              You can message your teachers and the school office. Other students are not listed.
            </p>
            <input placeholder="Search your teachers or the school office..." value={contactSearch} onChange={e => searchContactsDebounced(e.target.value)} autoFocus />
            <div style={{ maxHeight: 300, overflowY: 'auto' }}>
              {searching && <div className="spinner" style={{ margin: 16 }} />}
              {!searching && contactsError && (
                <div style={{ textAlign: 'center', color: '#ef4444', padding: 20, fontSize: 13 }}>{contactsError}</div>
              )}
              {!searching && !contactsError && contacts.length === 0 && contactSearch && (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20, fontSize: 13 }}>No one matched that search.</div>
              )}
              {!searching && !contactSearch && (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20, fontSize: 13 }}>
                  Type a name to find who you can message.
                </div>
              )}
              {contacts.map(c => (
                <div key={`${c.userType}:${c.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 8px', borderRadius: 8, borderBottom: '1px solid rgba(255,255,255,.05)' }}>
                  <Avatar src={c.avatar} name={c.name} size={36} online={c.online} showDot />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{c.roleLabel || 'Teacher'}</div>
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => startNewChat(c)}>Message</button>
                </div>
              ))}
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowNewChat(false)} style={{ alignSelf: 'flex-end' }}>Cancel</button>
          </div>
        </div>
      )}

      {showEditModal && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowEditModal(null)}>
          <div className="glass" style={{ width: 400, maxWidth: '100%', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans' }}>Edit Message</h3>
            <textarea value={editContent} onChange={e => setEditContent(e.target.value)} rows={3} />
            <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowEditModal(null)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={editMessage}>Save</button>
            </div>
          </div>
        </div>
      )}

      {showClearConfirm && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowClearConfirm(false)}>
          <div className="glass" style={{ width: 360, maxWidth: '100%', margin: 'auto', padding: 24, textAlign: 'center' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans', marginBottom: 12 }}>Clear Chat?</h3>
            <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 16 }}>This will clear all messages in this conversation.</p>
            <div className="flex gap-2" style={{ justifyContent: 'center' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowClearConfirm(false)}>Cancel</button>
              <button className="btn btn-danger btn-sm" onClick={clearRoom}>Clear</button>
            </div>
          </div>
        </div>
      )}

      {showGroupModal && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowGroupModal(false)}>
          <div className="glass" style={{ width: 420, maxWidth: '100%', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans', marginBottom: 4 }}>Create Group / Channel</h3>
            <input placeholder="Name" value={groupName} onChange={e => setGroupName(e.target.value)} />
            <select value={groupType} onChange={e => setGroupType(e.target.value)}>
              <option value="group">Group</option>
              <option value="channel">Channel</option>
            </select>
            <textarea placeholder="Description (optional)" value={groupDesc} onChange={e => setGroupDesc(e.target.value)} rows={2} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer' }}>
              <input type="checkbox" checked={groupPublic} onChange={e => setGroupPublic(e.target.checked)} style={{ width: 'auto' }} />
              Public — anyone can find and join
            </label>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
              A student group must include a teacher, since students cannot hold conversations among themselves.
            </p>
            {groupError && <div style={{ fontSize: 12, color: '#ef4444' }}>{groupError}</div>}
            <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowGroupModal(false)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={createGroup} disabled={!groupName.trim()}>Create</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Chat() {
  return (
  <ChatContent />
);
}
