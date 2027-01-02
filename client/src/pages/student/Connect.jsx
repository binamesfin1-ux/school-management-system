import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api, { WS_URL, assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import { VoiceRecorder, VoicePlayer } from '../../components/VoiceMessage';
import { Highlight } from '../../components/MessageSearch';
import './connect/connect.css';

// EduProject Connect — the premium Telegram-inspired workspace.
//
// It is a new presentation over the EXISTING realtime chat backend
// (/api/chat + the WebSocket hub in ws.js): rooms (direct/group/channel),
// messages, attachments, voice, edit/delete, typing, presence and unread counts
// all come from the same endpoints the previous Communication Center used, so no
// working infrastructure was replaced. The legacy post board lives on unchanged
// at /student/discussion and is linked here as "Community Discussions".
//
// Nothing on screen is simulated: every control calls a real endpoint, and
// anything the backend cannot yet do (reactions, pins, mute) is simply not shown.

const SECTIONS = [
  { key: 'direct', label: 'Direct Messages', icon: 'user' },
  { key: 'group', label: 'Groups', icon: 'users' },
  { key: 'channel', label: 'Channels', icon: 'megaphone' }
];

const EMOJIS = [
  '😀', '😄', '😁', '😊', '🙂', '😉', '😍', '😘', '😎', '🤔', '😴', '😢',
  '😅', '😂', '🤣', '😭', '😡', '😱', '🙌', '👏', '👍', '👎', '🙏', '💪',
  '🎉', '🔥', '⭐', '✅', '❌', '⚡', '💡', '📚', '✏️', '📌', '⏰', '📍',
  '❤️', '💙', '💜', '🎓', '🏆', '📝', '🧪', '🔬', '🌍', '☀️', '🙋', '🚀'
];

const POLICY_LABELS = { teacher: 'teachers', school_admin: 'the school office', student: 'students', parent: 'parents' };
const labelForPolicy = (col) => POLICY_LABELS[col] || String(col || '').replace('_', ' ');

const FALLBACK_REPORT_CATEGORIES = [
  { value: 'bullying', label: 'Bullying or harassment' },
  { value: 'threats', label: 'Threats or safety risk' },
  { value: 'hate', label: 'Hate or discrimination' },
  { value: 'unwanted_contact', label: 'Unwanted contact' },
  { value: 'spam', label: 'Spam or flooding' },
  { value: 'privacy', label: 'Privacy or personal information' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'harmful', label: 'Other harmful content' },
  { value: 'other', label: 'Other concern' }
];

function initials(name) {
  return (name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

function Avatar({ src, name, size = 40, online, showDot, kind }) {
  return (
    <div className="cx-av" style={{ position: 'relative', flexShrink: 0, width: size, height: size }}>
      {src ? (
        <img src={assetUrl(src)} alt="" style={{ width: size, height: size, borderRadius: kind === 'channel' || kind === 'group' ? 12 : '50%', objectFit: 'cover' }} />
      ) : (
        <div style={{
          width: size, height: size, borderRadius: kind === 'channel' || kind === 'group' ? 12 : '50%',
          background: kind === 'channel'
            ? 'linear-gradient(135deg,#8b5cf6,#6366f1)'
            : 'linear-gradient(135deg,var(--primary),var(--secondary))',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontWeight: 700, fontSize: size * 0.36, color: '#fff'
        }}>{kind === 'channel' ? <Icon name="megaphone" size={size * 0.5} /> : initials(name)}</div>
      )}
      {showDot && (
        <span style={{
          position: 'absolute', bottom: 0, right: 0, width: 11, height: 11, borderRadius: '50%',
          border: '2px solid var(--bg-base)', background: online ? 'var(--accent)' : 'var(--text-faint)'
        }} />
      )}
    </div>
  );
}

function linkify(text) {
  if (!text) return null;
  return String(text).split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part)
      ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>{part}</a>
      : part
  );
}

const dayKey = (d) => new Date(d).toDateString();
function dayLabel(d) {
  const date = new Date(d);
  const today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yest.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}
const timeOf = (d) => (d ? new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
function relTime(d) {
  if (!d) return '';
  const mins = Math.floor((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h`;
  const days = Math.floor(h / 24);
  if (days < 7) return `${days}d`;
  return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function previewOf(msg) {
  if (!msg) return '';
  if (msg.messageType === 'voice') return 'Voice message';
  if (msg.mediaUrl && !msg.content) return msg.fileName || 'Attachment';
  return String(msg.content || '').slice(0, 140);
}

function renderMedia(url, fileName) {
  if (!url) return null;
  const resolved = assetUrl(url);
  if (/\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url)) {
    return <a href={resolved} target="_blank" rel="noopener noreferrer"><img className="cx-media-img" src={resolved} alt={fileName || 'image'} loading="lazy" /></a>;
  }
  if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) {
    return <video src={resolved} controls style={{ maxWidth: 280, borderRadius: 10, marginTop: 4 }} />;
  }
  if (/\.(mp3|wav|ogg|m4a|aac|webm)(\?|$)/i.test(url)) {
    return <audio src={resolved} controls style={{ maxWidth: 280, marginTop: 4 }} />;
  }
  return (
    <a href={resolved} target="_blank" rel="noopener noreferrer" className="cx-media-file">
      <Icon name="file" size={16} />{fileName || 'Download file'}
    </a>
  );
}

const isEnglish = (t) => /^[\x20-\x7E\s]*$/.test(t);

function ConnectContent({ portal = 'student' }) {
  const { session } = useAuth();
  const myId = portal === 'student' ? session?.student_id
    : portal === 'parent' ? session?.username
      : (session?.admin_id || session?.id || session?.username);

  const [rooms, setRooms] = useState([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [activeRoom, setActiveRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [typingUser, setTypingUser] = useState(null);
  const [onlineStatus, setOnlineStatus] = useState({});
  const [input, setInput] = useState('');
  const [replyTarget, setReplyTarget] = useState(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [policy, setPolicy] = useState(null);
  const [roomsError, setRoomsError] = useState('');
  const [restriction, setRestriction] = useState(null);
  const [community, setCommunity] = useState(null);
  const [reportTarget, setReportTarget] = useState(null);
  const [reportCategory, setReportCategory] = useState('bullying');
  const [reportExplanation, setReportExplanation] = useState('');
  const [reportOngoing, setReportOngoing] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportSent, setReportSent] = useState('');
  const [query, setQuery] = useState('');
  const [section, setSection] = useState('all');
  const [collapsed, setCollapsed] = useState({});
  const [mobileChat, setMobileChat] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [roomInfo, setRoomInfo] = useState(null);
  const [translated, setTranslated] = useState({});
  const [translatingId, setTranslatingId] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const [scrollToId, setScrollToId] = useState(null);
  const [unreadAnchor, setUnreadAnchor] = useState(null);

  // Conversation search
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchBusy, setSearchBusy] = useState(false);

  // Compose modals
  const [showNewChat, setShowNewChat] = useState(false);
  const [contactQuery, setContactQuery] = useState('');
  const [contacts, setContacts] = useState([]);
  const [searching, setSearching] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [showGroup, setShowGroup] = useState(false);
  const [groupForm, setGroupForm] = useState({ name: '', type: 'group', description: '', isPublic: false });
  const [groupError, setGroupError] = useState('');
  const [editModal, setEditModal] = useState(null);
  const [editContent, setEditContent] = useState('');
  const [clearOpen, setClearOpen] = useState(false);

  const wsRef = useRef(null);
  const pollRef = useRef(null);
  const reconnectRef = useRef(null);
  const closedRef = useRef(false);
  const activeRoomRef = useRef(null);
  const roomInfoRef = useRef(null);
  const lastSentRef = useRef(null);
  const endRef = useRef(null);
  const typingRef = useRef(null);
  const contactTimerRef = useRef(null);
  const searchTimerRef = useRef(null);
  const textareaRef = useRef(null);
  const fileRef = useRef(null);

  const isMine = (m) => m.senderType === portal && String(m.senderIdentifier) === String(myId);

  const roomTitle = (r) => (r ? (r.type === 'direct' ? (r.other?.name || r.name || 'Conversation') : (r.name || 'Conversation')) : '');
  const roomAvatar = (r) => (r?.type === 'direct' ? r.other?.avatar : r?.avatar);

  // ------------------------------------------------------------- data loading
  const fetchRooms = useCallback(async (silent = false) => {
    try {
      const res = await api.get('/chat/rooms', silent ? { silent: true } : undefined);
      setRooms(res.data.rooms || []);
      if (res.data.policy) setPolicy(res.data.policy);
      setRestriction(res.data.restriction || null);
      setRoomsError('');
    } catch (err) {
      // Keep the last known room list, but tell the student the refresh failed
      // instead of silently pretending the conversation is current.
      if (!silent) setRoomsError(err?.response?.data?.error || 'Could not refresh conversations.');
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  const fetchCommunity = useCallback(async () => {
    try {
      const res = await api.get('/chat/community');
      setCommunity(res.data);
      if (res.data?.restriction) setRestriction(res.data.restriction);
    } catch {
      // The policy page still exists, so a failed metadata fetch is not fatal.
      setCommunity(null);
    }
  }, []);

  const fetchMessages = useCallback(async (room, silent = false) => {
    if (!silent) setLoadingMessages(true);
    try {
      const res = await api.get(`/chat/messages?roomId=${room._id}`, silent ? { silent: true } : undefined);
      const list = res.data.messages || [];
      setMessages(list);
      // "New messages" divider sits where reading began.
      const unread = room.unread || 0;
      setUnreadAnchor(unread > 0 ? Math.max(0, list.length - unread) : null);
    } catch {
      setMessages([]);
    }
    if (!silent) setLoadingMessages(false);
  }, []);

  const fetchRoomInfo = useCallback(async (roomId) => {
    try {
      const res = await api.get(`/chat/room/${roomId}/info`);
      setRoomInfo(res.data);
      roomInfoRef.current = res.data;
    } catch {
      setRoomInfo(null);
      roomInfoRef.current = null;
    }
  }, []);

  // The typing frame carries an id, not a name, so it is resolved against the
  // member list of the room on screen (falling back to the other person in a DM).
  const nameForUser = useCallback((userId) => {
    const info = roomInfoRef.current;
    const hit = info?.members?.find(m => String(m.id) === String(userId));
    if (hit?.name) return hit.name;
    const room = activeRoomRef.current;
    if (room?.type === 'direct') return roomTitle(room);
    return 'Someone';
  }, []);

  const selectRoom = useCallback((room) => {
    activeRoomRef.current = room;
    lastSentRef.current = null;
    setActiveRoom(room);
    setMessages([]);
    setRoomInfo(null);
    setTypingUser(null);
    setReplyTarget(null);
    setEmojiOpen(false);
    setSendFailed(false);
    setTranslated({});
    setUnreadAnchor(null);
    setMobileChat(true);
    setRooms(prev => prev.map(r => (r._id === room._id ? { ...r, unread: 0 } : r)));
    fetchMessages(room);
    fetchRoomInfo(room._id);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'join_room', roomId: room._id }));
    }
  }, [fetchMessages, fetchRoomInfo]);

  useEffect(() => { fetchRooms(); }, [fetchRooms]);
  useEffect(() => { fetchCommunity(); }, [fetchCommunity]);

  // ------------------------------------------------------------- websocket
  // A socket send is declined when the pair is not allowed, the caller is not a
  // participant, or the attachment was not uploaded. The same send is retried
  // once over REST, which validates properly and reports a real reason, so typed
  // text is never silently lost. On failure the text is put back in the box.
  const retryOverRest = useCallback(async (payload) => {
    if (!payload) return;
    try {
      await api.post('/chat/message', payload);
      setSendFailed(false);
      lastSentRef.current = null;
      const room = activeRoomRef.current;
      if (room) fetchMessages(room);
    } catch (err) {
      setSendFailed(true);
      lastSentRef.current = null;
      setInput(prev => prev || payload.content || '');
      if (err?.response?.data?.error) setContactsError('');
    }
  }, [fetchMessages]);

  const startPolling = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(() => {
      const room = activeRoomRef.current;
      if (room) fetchMessages(room, true);
      fetchRooms(true);
    }, 4000);
  }, [fetchMessages, fetchRooms]);

  const handleFrame = useCallback((data) => {
    const room = activeRoomRef.current;
    switch (data.type) {
      case 'new_message':
        if (room && data.roomId === room._id) {
          if (lastSentRef.current && lastSentRef.current.roomId === data.roomId) lastSentRef.current = null;
          setSendFailed(false);
          setMessages(prev => (prev.some(m => m._id === data.message._id) ? prev : [...prev, data.message]));
        }
        fetchRooms();
        break;
      case 'typing':
        if (room && data.roomId === room._id) {
          setTypingUser(nameForUser(data.userId));
          setTimeout(() => setTypingUser(null), 3000);
        }
        break;
      case 'user_status':
        setOnlineStatus(prev => ({ ...prev, [data.userId]: data.isOnline === true }));
        break;
      case 'message_deleted':
        setMessages(prev => prev.map(m => (m._id === data.msgId ? { ...m, isDeleted: true, content: '' } : m)));
        break;
      case 'message_edited':
        setMessages(prev => prev.map(m => (m._id === data.msgId ? { ...m, content: data.content, isEdited: true } : m)));
        break;
      case 'room_cleared':
        if (room && data.roomId === room._id) setMessages([]);
        break;
      case 'chat_message_rejected':
        if (data.restricted) {
          setRestriction(data.restriction || { reason: data.reason });
          setInput(prev => prev || lastSentRef.current?.content || '');
          lastSentRef.current = null;
          setSendFailed(false);
          break;
        }
        if (data.roomId && room && data.roomId === room._id) retryOverRest(lastSentRef.current);
        break;
      case 'error':
        if (data.roomId && room && data.roomId === room._id) retryOverRest(lastSentRef.current);
        break;
      default:
        break;
    }
  }, [fetchRooms, retryOverRest, nameForUser]);

  useEffect(() => {
    closedRef.current = false;
    const connect = () => {
      const token = localStorage.getItem('token');
      if (!token) return;
      try {
        const ws = new WebSocket(`${WS_URL}?token=${token}&portal=${portal}`);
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
          reconnectRef.current = setTimeout(connect, 4000);
        };
        ws.onerror = () => ws.close();
        ws.onmessage = (event) => {
          try { handleFrame(JSON.parse(event.data)); } catch { /* ignore malformed */ }
        };
      } catch {
        if (closedRef.current) return;
        setWsConnected(false);
        startPolling();
        reconnectRef.current = setTimeout(connect, 4000);
      }
    };
    connect();
    return () => {
      closedRef.current = true;
      wsRef.current?.close();
      if (pollRef.current) clearInterval(pollRef.current);
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
    };
  }, [portal, handleFrame, startPolling]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages, typingUser, activeRoom]);

  useEffect(() => {
    if (!scrollToId) return;
    const el = document.getElementById(`cx-msg-${scrollToId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightId(scrollToId);
      const t = setTimeout(() => setHighlightId(null), 1600);
      return () => clearTimeout(t);
    }
  }, [scrollToId, messages]);

  // ------------------------------------------------------------- sending
  const buildReply = () => replyTarget
    ? { msgId: replyTarget._id, senderName: replyTarget.senderName || roomTitle(activeRoom), preview: previewOf(replyTarget) }
    : undefined;

  const sendPayload = async (payload) => {
    if (restriction) {
      setSendFailed(false);
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      lastSentRef.current = payload;
      wsRef.current.send(JSON.stringify({ type: 'chat_message', ...payload }));
    } else {
      try {
        await api.post('/chat/message', payload);
        fetchMessages(activeRoom);
      } catch {
        setSendFailed(true);
        setInput(payload.content || '');
      }
    }
  };

  const sendMessage = async () => {
    const content = input.trim();
    if (!content || !activeRoom || restriction) return;
    if (!isEnglish(content)) { alert('Please type in English only.'); return; }
    const replyTo = buildReply();
    setInput('');
    setReplyTarget(null);
    setEmojiOpen(false);
    await sendPayload({ roomId: activeRoom._id, content, replyTo });
  };

  const handleTyping = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN && activeRoom) {
      clearTimeout(typingRef.current);
      wsRef.current.send(JSON.stringify({ type: 'typing', roomId: activeRoom._id }));
      typingRef.current = setTimeout(() => {}, 2000);
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  };

  const autoGrow = (el) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !activeRoom || restriction) return;
    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('roomId', activeRoom._id);
    try {
      const res = await api.post('/chat/file', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      await sendPayload({
        roomId: activeRoom._id,
        content: file.name,
        mediaUrl: res.data.mediaUrl || res.data.url,
        messageType: res.data.messageType || 'file',
        replyTo: buildReply()
      });
      setReplyTarget(null);
    } catch {
      alert('File upload failed. Please try again.');
    }
    setUploading(false);
    e.target.value = '';
  };

  const sendVoice = async (formData) => {
    if (!activeRoom || restriction) return;
    const res = await api.post('/chat/voice', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    await sendPayload({
      roomId: activeRoom._id,
      content: 'Voice message',
      mediaUrl: res.data.mediaUrl,
      fileName: res.data.fileName,
      messageType: 'voice',
      durationSeconds: res.data.durationSeconds,
      replyTo: buildReply()
    });
    setReplyTarget(null);
  };

  const editMessage = async () => {
    if (!editContent.trim() || !editModal) return;
    try {
      await api.post('/chat/actions', { action: 'edit', msgId: editModal._id, content: editContent });
      setMessages(prev => prev.map(m => (m._id === editModal._id ? { ...m, content: editContent, isEdited: true } : m)));
      setEditModal(null);
    } catch { /* surfaced by the list refreshing */ }
  };

  const deleteMessage = async (msgId) => {
    if (!window.confirm('Delete this message for everyone?')) return;
    try {
      await api.post('/chat/actions', { action: 'delete', msgId });
      setMessages(prev => prev.map(m => (m._id === msgId ? { ...m, isDeleted: true, content: '' } : m)));
    } catch { /* no-op */ }
  };

  const clearRoom = async () => {
    if (!activeRoom) return;
    try {
      await api.post('/chat/actions', { action: 'clear_room', roomId: activeRoom._id });
      setMessages([]);
      setClearOpen(false);
    } catch { /* no-op */ }
  };

  const closeReport = () => {
    setReportTarget(null);
    setReportError('');
    setReportSent('');
    setReportExplanation('');
    setReportOngoing(false);
  };

  const openReport = (msg) => {
    const firstCategory = community?.categories?.[0]?.value || 'bullying';
    setReportTarget(msg);
    setReportCategory(firstCategory);
    setReportExplanation('');
    setReportOngoing(false);
    setReportError('');
    setReportSent('');
  };

  const submitReport = async () => {
    if (!reportTarget || !activeRoom) return;
    if (reportCategory === 'other' && reportExplanation.trim().length < 3) {
      setReportError('Please explain the concern so a reviewer has context.');
      return;
    }
    setReportBusy(true);
    setReportError('');
    try {
      const res = await api.post('/chat/reports', {
        roomId: activeRoom._id,
        msgId: reportTarget._id,
        category: reportCategory,
        explanation: reportExplanation,
        ongoing: reportOngoing
      });
      setReportSent(res.data?.message || 'Thank you. Your report has been sent for confidential review.');
    } catch (err) {
      setReportError(err?.response?.data?.error || 'Could not submit your report. Please try again.');
    } finally {
      setReportBusy(false);
    }
  };

  const translate = async (msg) => {
    if (translated[msg._id]) {
      setTranslated(prev => { const n = { ...prev }; delete n[msg._id]; return n; });
      return;
    }
    setTranslatingId(msg._id);
    try {
      const res = await api.post('/translate', { text: msg.content, targetLang: 'am' });
      setTranslated(prev => ({ ...prev, [msg._id]: res.data.translated || res.data.text || 'Translation unavailable' }));
    } catch {
      setTranslated(prev => ({ ...prev, [msg._id]: 'Translation failed' }));
    }
    setTranslatingId(null);
  };

  // ------------------------------------------------------------- search
  useEffect(() => {
    clearTimeout(searchTimerRef.current);
    if (!searchOpen || searchTerm.trim().length < 2) { setSearchResults([]); return; }
    setSearchBusy(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: searchTerm.trim() });
        if (activeRoom) params.set('roomId', activeRoom._id);
        const res = await api.get(`/chat/search?${params.toString()}`);
        setSearchResults(res.data.results || []);
      } catch { setSearchResults([]); }
      setSearchBusy(false);
    }, 300);
    return () => clearTimeout(searchTimerRef.current);
  }, [searchTerm, searchOpen, activeRoom]);

  const jumpToResult = async (hit) => {
    setSearchOpen(false);
    setSearchTerm('');
    if (!activeRoom || activeRoom._id !== hit.roomId) {
      const known = rooms.find(r => r._id === hit.roomId);
      if (known) {
        selectRoom(known);
        setTimeout(() => setScrollToId(hit._id), 600);
      }
      return;
    }
    setScrollToId(hit._id);
  };

  // ------------------------------------------------------------- compose
  const searchContacts = (value) => {
    clearTimeout(contactTimerRef.current);
    setContactQuery(value);
    if (!value.trim()) { setContacts([]); setContactsError(''); return; }
    setSearching(true);
    contactTimerRef.current = setTimeout(async () => {
      try {
        const res = await api.get(`/chat/contacts?query=${encodeURIComponent(value)}`);
        setContacts(res.data.contacts || []);
        if (res.data.policy) setPolicy(res.data.policy);
        setContactsError('');
      } catch {
        setContacts([]);
        setContactsError('Could not load your contacts.');
      }
      setSearching(false);
    }, 350);
  };

  const openConversation = async (contact) => {
    if (restriction) {
      setContactsError('Your messaging is temporarily restricted. You can still read existing conversations.');
      return;
    }
    try {
      const res = await api.post('/chat/room/create', { targetUserType: contact.userType, targetId: contact.id });
      setShowNewChat(false);
      setContactQuery('');
      setContacts([]);
      const fresh = (await api.get('/chat/rooms')).data.rooms || [];
      setRooms(fresh);
      const room = fresh.find(r => String(r._id) === String(res.data.roomId));
      if (room) selectRoom(room);
    } catch (e) {
      setContactsError(e?.response?.data?.error || 'Could not open that conversation.');
    }
  };

  const createGroup = async () => {
    if (!groupForm.name.trim()) return;
    if (restriction) { setGroupError('Your messaging is temporarily restricted.'); return; }
    setGroupError('');
    try {
      const res = await api.post('/chat/group', {
        action: 'create', name: groupForm.name, type: groupForm.type,
        description: groupForm.description, isPublic: groupForm.isPublic
      });
      setShowGroup(false);
      setGroupForm({ name: '', type: 'group', description: '', isPublic: false });
      if (res.data.roomId) {
        const fresh = (await api.get('/chat/rooms')).data.rooms || [];
        setRooms(fresh);
        const room = fresh.find(r => String(r._id) === String(res.data.roomId));
        if (room) selectRoom(room);
      } else {
        fetchRooms();
      }
    } catch (e) {
      setGroupError(e?.response?.data?.error || 'Could not create the group.');
    }
  };

  // ------------------------------------------------------------- derived
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rooms.filter(r => {
      if (section !== 'all' && r.type !== section) return false;
      if (!q) return true;
      const hay = `${roomTitle(r)} ${r.preview || ''} ${r.other?.roleLabel || ''}`.toLowerCase();
      return hay.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, query, section]);

  const groupedSections = useMemo(() => SECTIONS
    .map(s => ({ ...s, rooms: filtered.filter(r => r.type === s.key) }))
    .filter(s => (section === 'all' ? true : s.key === section) && s.rooms.length > 0), [filtered, section]);

  const totalUnread = rooms.reduce((n, r) => n + (r.unread || 0), 0);
  const thread = useMemo(() => {
    const out = [];
    let lastDay = null;
    messages.forEach((m, i) => {
      const k = dayKey(m.createdAt);
      if (k !== lastDay) { out.push({ kind: 'day', key: `d-${k}`, at: m.createdAt }); lastDay = k; }
      if (unreadAnchor !== null && i === unreadAnchor) out.push({ kind: 'unread', key: 'unread' });
      out.push({ kind: 'msg', key: m._id, msg: m, i });
    });
    return out;
  }, [messages, unreadAnchor]);

  const sharedMedia = useMemo(() => messages.filter(m => m.mediaUrl && !m.isDeleted), [messages]);

  const activeOnline = activeRoom?.type === 'direct'
    ? (onlineStatus[activeRoom.other?.id] ?? activeRoom.otherOnline)
    : null;

  // ------------------------------------------------------------- sidebar
  const sidebar = (
    <aside className="cx-sidebar" aria-label="Conversations">
      <div className="cx-brand">
        <div className="cx-brand-mark">EC</div>
        <div className="cx-brand-text">
          <span className="cx-brand-name">EduProject Connect</span>
          <span className="cx-brand-sub">School communication</span>
        </div>
        <span className={`cx-conn ${wsConnected ? 'cx-on' : ''}`} title={wsConnected ? 'Live' : 'Reconnecting'} aria-label={wsConnected ? 'Live connection' : 'Reconnecting'} />
      </div>

      <div className="cx-search-row">
        <div className="cx-search">
          <Icon name="search" size={15} style={{ color: 'var(--text-muted)' }} />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
          {query && <button className="cx-tool" onClick={() => setQuery('')} aria-label="Clear search"><Icon name="x" size={14} /></button>}
        </div>
        <button className="cx-icon-btn cx-primary" onClick={() => setShowNewChat(true)} title="New message" aria-label="New message"><Icon name="edit" size={17} /></button>
      </div>

      <div className="cx-sections">
        {[{ key: 'all', label: 'All' }, ...SECTIONS.map(s => ({ key: s.key, label: s.label.replace('Direct ', '') }))].map(s => (
          <button key={s.key} className={`cx-chip ${section === s.key ? 'cx-active' : ''}`} onClick={() => setSection(s.key)}>{s.label}</button>
        ))}
      </div>

      <div className="cx-list">
        <div className="cx-list-group">
          <Link to="/student/discussion" className="cx-list-head" style={{ textDecoration: 'none', display: 'flex' }}>
            <Icon name="comment" size={13} />
            Community Discussions
            <Icon name="chevronRight" size={13} style={{ marginLeft: 'auto' }} />
          </Link>
          <Link to="/student/discussion" className="cx-room" style={{ textDecoration: 'none' }}>
            <Avatar name="CD" size={40} kind="group" />
            <div className="cx-room-body">
              <div className="cx-room-top"><span className="cx-room-name">Discussion Center</span></div>
              <div className="cx-room-bottom"><span className="cx-room-preview">Posts, questions and announcements</span></div>
            </div>
          </Link>
        </div>

        {roomsError && (
          <div className="cx-list-error" role="alert">
            <span>{roomsError}</span>
            <button className="cx-meta-btn" onClick={fetchRooms}>Retry</button>
          </div>
        )}
        {loadingRooms ? (
          <>{[0, 1, 2, 3, 4].map(i => <div key={i} className="cx-skel cx-skel-room" />)}</>
        ) : groupedSections.length === 0 ? (
          <div className="cx-empty-mini">
            {query ? `No conversations match “${query}”.` : 'No conversations yet. Start one with the compose button.'}
          </div>
        ) : groupedSections.map(grp => (
          <div className="cx-list-group" key={grp.key}>
            <button className="cx-list-head" onClick={() => setCollapsed(c => ({ ...c, [grp.key]: !c[grp.key] }))} aria-expanded={!collapsed[grp.key]}>
              <Icon name={grp.icon} size={13} />
              {grp.label}
              <span style={{ marginLeft: 4 }}>· {grp.rooms.length}</span>
              <Icon name={collapsed[grp.key] ? 'chevronRight' : 'chevronDown'} size={13} style={{ marginLeft: 'auto' }} />
            </button>
            {!collapsed[grp.key] && grp.rooms.map(room => {
              const online = room.type === 'direct' ? (onlineStatus[room.other?.id] ?? room.otherOnline) : undefined;
              return (
                <button key={room._id} className={`cx-room ${activeRoom?._id === room._id ? 'cx-active' : ''}`} onClick={() => selectRoom(room)}>
                  <Avatar src={roomAvatar(room)} name={roomTitle(room)} size={40} kind={room.type !== 'direct' ? room.type : undefined} online={online} showDot={room.type === 'direct'} />
                  <div className="cx-room-body">
                    <div className="cx-room-top">
                      <span className="cx-room-name">{roomTitle(room)}</span>
                      <span className="cx-room-time">{relTime(room.previewAt)}</span>
                    </div>
                    <div className="cx-room-bottom">
                      {room.type !== 'direct' && <Icon name={room.type === 'channel' ? 'megaphone' : 'users'} size={11} style={{ color: 'var(--text-faint)' }} />}
                      <span className="cx-room-preview">{room.preview || 'No messages yet'}</span>
                      {room.unread > 0 && <span className="cx-badge">{room.unread > 99 ? '99+' : room.unread}</span>}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );

  // ------------------------------------------------------------- message row
  const canReport = portal === 'student' && activeRoom?.type === 'direct' && activeRoom?.other?.userType === 'student';
  const renderMessage = (m) => {
    const mine = isMine(m);
    if (m.senderType === 'system') {
      return <div className="cx-row" key={m._id}><div className="cx-bubble cx-system">{m.content}</div></div>;
    }
    const deleted = m.isDeleted;
    const flagged = m.isFlagged && !mine;
    return (
      <div key={m._id} id={`cx-msg-${m._id}`} className={`cx-row ${mine ? 'cx-mine' : 'cx-them'} ${highlightId === m._id ? 'cx-jump-hi' : ''}`}>
        {!mine && <Avatar src={m.senderAvatar} name={m.senderName} size={30} />}
        <div className="cx-bubble-wrap">
          {!mine && activeRoom?.type !== 'direct' && <div className="cx-sender">{m.senderName}</div>}
          <div className={`cx-bubble ${deleted ? 'cx-deleted' : ''} ${flagged ? 'cx-flagged' : ''}`}>
            {!deleted && m.replyTo?.msgId && (
              <button className="cx-reply-quote" onClick={() => setScrollToId(m.replyTo.msgId)}>
                <b>{m.replyTo.senderName || 'Reply'}</b>
                <span>{m.replyTo.preview || ''}</span>
              </button>
            )}
            {deleted ? (
              <span>This message was deleted</span>
            ) : (
              <>
                {m.messageType === 'voice' ? (
                  <VoicePlayer src={assetUrl(m.mediaUrl)} durationSeconds={m.durationSeconds} mine={mine} />
                ) : (
                  m.content && <div style={{ whiteSpace: 'pre-wrap' }}>{linkify(m.content)}</div>
                )}
                {m.mediaUrl && m.messageType !== 'voice' && renderMedia(m.mediaUrl, m.fileName)}
                {flagged && (
                  <div className="cx-review-note">
                    <Icon name="shield" size={12} /> Flagged for human review. This is a suggestion, not a disciplinary decision.
                  </div>
                )}
              </>
            )}
          </div>
          {!deleted && (
            <div className="cx-meta">
              <span className="cx-time">{timeOf(m.createdAt)}{m.isEdited ? ' · edited' : ''}</span>
              {m.content && m.messageType !== 'voice' && (
                <button className="cx-meta-btn" onClick={() => translate(m)}>{translatingId === m._id ? '…' : translated[m._id] ? 'Hide translation' : 'Translate'}</button>
              )}
              {!mine && <button className="cx-meta-btn" onClick={() => setReplyTarget(m)}>Reply</button>}
              {!mine && canReport && <button className="cx-meta-btn cx-report-btn" onClick={() => openReport(m)}>Report</button>}
              {mine && m.messageType === 'text' && !restriction && <button className="cx-meta-btn" onClick={() => { setEditModal(m); setEditContent(m.content); }}>Edit</button>}
              {mine && <button className="cx-meta-btn cx-danger" onClick={() => deleteMessage(m._id)}>Delete</button>}
            </div>
          )}
          {translated[m._id] && <div className="cx-translated">{translated[m._id]}</div>}
        </div>
      </div>
    );
  };

  // ------------------------------------------------------------- thread
  const threadView = (
    <main className="cx-main">
      <div className="cx-header">
        <button className="cx-icon-btn cx-back" onClick={() => { setMobileChat(false); setActiveRoom(null); activeRoomRef.current = null; }} aria-label="Back to conversations"><Icon name="chevronLeft" size={18} /></button>
        <Avatar src={roomAvatar(activeRoom)} name={roomTitle(activeRoom)} size={40} kind={activeRoom?.type !== 'direct' ? activeRoom?.type : undefined} online={activeOnline} showDot={activeRoom?.type === 'direct'} />
        <div className="cx-head-main">
          <div className="cx-head-name">
            {roomTitle(activeRoom)}
            {activeRoom?.type === 'channel' && <Icon name="megaphone" size={13} style={{ color: 'var(--secondary)' }} />}
          </div>
          <div className="cx-head-sub">
            {activeRoom?.type === 'direct'
              ? (activeOnline ? 'Online' : 'Offline')
              : roomInfo ? `${roomInfo.memberCount} member${roomInfo.memberCount === 1 ? '' : 's'}${activeRoom?.type === 'channel' ? ' · channel' : ''}` : 'Group'}
          </div>
        </div>
        <div className="cx-head-actions">
          <button className="cx-icon-btn" onClick={() => { setSearchOpen(o => !o); setSearchTerm(''); setSearchResults([]); }} aria-label="Search in conversation" title="Search in conversation"><Icon name="search" size={17} /></button>
          <button className="cx-icon-btn" onClick={() => setPanelOpen(o => !o)} aria-label="Conversation details" title="Conversation details"><Icon name="users" size={17} /></button>
          <button className="cx-icon-btn" onClick={() => setClearOpen(true)} aria-label="Conversation settings" title="Conversation settings"><Icon name="settings" size={17} /></button>
        </div>
      </div>

      {searchOpen && (
        <div className="cx-search-pop">
          <input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder="Search in this conversation…" autoFocus aria-label="Search in conversation" />
          {searchBusy && <div className="spinner spinner-sm" style={{ margin: '10px auto' }} />}
          {!searchBusy && searchTerm.trim().length >= 2 && searchResults.length === 0 && (
            <div className="text-muted" style={{ fontSize: 12.5, marginTop: 8 }}>No messages match “{searchTerm.trim()}”.</div>
          )}
          {searchResults.map(hit => (
            <button key={hit._id} className="cx-hit" onClick={() => jumpToResult(hit)}>
              <div className="cx-hit-meta"><b>{hit.roomName}</b><span>{hit.senderName}</span><span style={{ marginLeft: 'auto' }}>{relTime(hit.createdAt)}</span></div>
              <div style={{ fontSize: 13 }}><Highlight text={hit.snippet} term={searchTerm} /></div>
            </button>
          ))}
        </div>
      )}

      <div className="cx-thread" role="log" aria-label="Messages">
        {loadingMessages ? (
          <>{[0, 1, 2, 3].map(i => <div key={i} className="cx-skel" style={{ height: 46, width: i % 2 ? '55%' : '42%', alignSelf: i % 2 ? 'flex-end' : 'flex-start' }} />)}</>
        ) : messages.length === 0 ? (
          <div className="cx-empty-mini" style={{ margin: 'auto' }}>No messages yet — say hello to start the conversation.</div>
        ) : (
          thread.map(item => item.kind === 'day'
            ? <div className="cx-daysep" key={item.key}><span>{dayLabel(item.at)}</span></div>
            : item.kind === 'unread'
              ? <div className="cx-unread" key={item.key}><span>New messages</span></div>
              : renderMessage(item.msg))
        )}
        {uploading && <div className="cx-row cx-mine"><div className="cx-bubble" style={{ opacity: 0.7 }}>Uploading…</div></div>}
        {typingUser && <div className="cx-typing">{typingUser} is typing<span className="cx-typing-dots"><span>.</span><span>.</span><span>.</span></span></div>}
        <div ref={endRef} />
      </div>

      {restriction && (
        <div className="cx-restriction-banner" role="status">
          <Icon name="lock" size={16} />
          <div>
            <b>Messaging temporarily restricted</b>
            <span>
              {restriction.reason || 'A school reviewer restricted messaging.'}
              {restriction.expiresAt ? ` Until ${new Date(restriction.expiresAt).toLocaleString()}.` : ''}
              {' '}You can still read this conversation.
            </span>
          </div>
        </div>
      )}

      <div className="cx-composer" style={{ position: 'relative' }}>
        {replyTarget && (
          <div className="cx-reply-strip">
            <Icon name="chat" size={14} style={{ color: 'var(--primary)' }} />
            <b>{replyTarget.senderName || 'Reply'}</b>
            <span className="cx-reply-text">{previewOf(replyTarget)}</span>
            <button className="cx-tool" onClick={() => setReplyTarget(null)} aria-label="Cancel reply"><Icon name="x" size={14} /></button>
          </div>
        )}
        <div className="cx-composer-inner">
          <button className="cx-tool" onClick={() => fileRef.current?.click()} aria-label="Attach file" title="Attach file" disabled={!!restriction}><Icon name="file" size={18} /></button>
          <input ref={fileRef} type="file" onChange={handleFile} style={{ display: 'none' }} aria-hidden="true" />
          <textarea
            ref={textareaRef}
            value={input}
            onChange={e => { setInput(e.target.value); autoGrow(e.target); }}
            onKeyDown={onKeyDown}
            onInput={handleTyping}
            rows={1}
            placeholder={restriction ? 'Messaging is temporarily restricted' : 'Write a message…'}
            aria-label="Message"
            disabled={!!restriction}
          />
          <button className="cx-tool" onClick={() => setEmojiOpen(o => !o)} aria-label="Emoji" title="Emoji" disabled={!!restriction}><Icon name="heart" size={18} /></button>
          <VoiceRecorder onSend={sendVoice} disabled={!activeRoom || !!restriction} />
          <button className="cx-send" onClick={sendMessage} disabled={!input.trim() || !!restriction} aria-label="Send message"><Icon name="send" size={18} /></button>
        </div>
        {sendFailed && <div className="cx-composer-note" style={{ color: 'var(--danger)' }}>Message failed to send. Press send again to retry.</div>}
        {emojiOpen && (
          <div className="cx-emoji-pop" role="menu" aria-label="Emoji picker">
            {EMOJIS.map(e => <button key={e} onClick={() => { setInput(v => v + e); setEmojiOpen(false); textareaRef.current?.focus(); }}>{e}</button>)}
          </div>
        )}
      </div>
    </main>
  );

  // ------------------------------------------------------------- context panel
  const panel = panelOpen && activeRoom && (
    <aside className="cx-panel" aria-label="Conversation details">
      <div className="cx-panel-scroll">
        <div className="cx-panel-profile">
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <Avatar src={roomAvatar(activeRoom)} name={roomTitle(activeRoom)} size={72} kind={activeRoom?.type !== 'direct' ? activeRoom?.type : undefined} online={activeOnline} showDot={activeRoom?.type === 'direct'} />
          </div>
          <h3>{roomTitle(activeRoom)}</h3>
          <div className="text-muted" style={{ fontSize: 12 }}>
            {activeRoom?.type === 'direct' ? (activeOnline ? 'Online' : 'Offline')
              : roomInfo ? `${roomInfo.memberCount} member${roomInfo.memberCount === 1 ? '' : 's'}` : ''}
          </div>
        </div>

        {(roomInfo?.room?.description || activeRoom?.description) && (
          <div className="cx-panel-section">
            <div className="cx-panel-label">Description</div>
            <div className="cx-panel-desc">{roomInfo?.room?.description || activeRoom?.description}</div>
          </div>
        )}

        {activeRoom?.type !== 'direct' && roomInfo?.members?.length > 0 && (
          <div className="cx-panel-section">
            <div className="cx-panel-label">Members · {roomInfo.memberCount}</div>
            {roomInfo.members.map(m => (
              <div className="cx-member" key={`${m.userType}:${m.id}`}>
                <Avatar src={m.avatar} name={m.name} size={34} online={m.online} showDot />
                <div className="cx-member-body">
                  <div className="cx-member-name">{m.name}</div>
                  <div className="cx-member-role">
                    {['owner', 'admin'].includes(m.role) ? `${m.role === 'owner' ? 'Owner' : 'Admin'} · ` : ''}{m.roleLabel || m.role}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="cx-panel-section">
          <div className="cx-panel-label">Shared media · {sharedMedia.length}</div>
          {sharedMedia.length === 0 ? (
            <div className="text-muted" style={{ fontSize: 12.5 }}>Files and images shared here will appear in this list.</div>
          ) : (
            <>
              <div className="cx-media-grid">
                {sharedMedia.filter(m => /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(m.mediaUrl)).slice(0, 9).map(m => (
                  <a key={m._id} href={assetUrl(m.mediaUrl)} target="_blank" rel="noopener noreferrer">
                    <img src={assetUrl(m.mediaUrl)} alt={m.fileName || 'media'} loading="lazy" />
                  </a>
                ))}
              </div>
              {sharedMedia.filter(m => !/\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(m.mediaUrl)).slice(0, 8).map(m => (
                <a key={m._id} className="cx-media-file-row" href={assetUrl(m.mediaUrl)} target="_blank" rel="noopener noreferrer">
                  <Icon name="file" size={15} />{m.fileName || 'Attachment'}<span style={{ marginLeft: 'auto' }}>{relTime(m.createdAt)}</span>
                </a>
              ))}
            </>
          )}
        </div>

        <div className="cx-panel-section">
          <div className="cx-panel-label">Safety</div>
          <div className="text-muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
            Direct messages between students can be flagged by transparent rules or BnexusAI and are reviewed by trained staff. Automation never decides discipline on its own.
          </div>
          <div className="text-muted" style={{ fontSize: 11.5, lineHeight: 1.55, marginTop: 6 }}>
            Reports are confidential. Use the Report action on a message that breaches the community guidelines.
          </div>
          <Link to="/student/community-policy" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }}>Community guidelines</Link>
        </div>
      </div>
    </aside>
  );

  // ------------------------------------------------------------- hero
  const hero = (
    <main className="cx-main">
      <div className="cx-hero">
        <div className="cx-hero-mark"><Icon name="chat" size={34} /></div>
        <h2>Welcome to Connect</h2>
        <p>Message classmates, teachers and the school office, and keep up with class groups and official channels in one place.</p>
        <div className="cx-hero-actions">
          <button className="btn btn-primary" onClick={() => setShowNewChat(true)} disabled={!!restriction}><Icon name="edit" size={15} /> New message</button>
          <button className="btn btn-outline" onClick={() => setShowGroup(true)} disabled={!!restriction}><Icon name="users" size={15} /> New group</button>
          <Link className="btn btn-ghost" to="/student/discussion">Community discussions</Link>
        </div>
        {policy && (
          <p style={{ fontSize: 12 }}>You can currently message {(policy.allowed || []).map(labelForPolicy).join(', ')}.</p>
        )}
        <p className="cx-hero-safety">
          <Icon name="shield" size={13} /> Direct messages between students are protected by a human-reviewed safety process. Reports are confidential, and automated suggestions never decide discipline.
        </p>
        {restriction && (
          <div className="cx-hero-restriction">
            <Icon name="lock" size={15} />
            <span>Messaging is temporarily restricted{restriction.expiresAt ? ` until ${new Date(restriction.expiresAt).toLocaleString()}` : ''}. You can still read conversations.</span>
          </div>
        )}
        {roomsError && (
          <div className="cx-hero-error" role="alert">
            <span>{roomsError}</span>
            <button className="btn btn-ghost btn-sm" onClick={fetchRooms}>Retry</button>
          </div>
        )}
        {totalUnread > 0 && <p style={{ fontSize: 12 }}>{totalUnread} unread message{totalUnread === 1 ? '' : 's'} waiting.</p>}
      </div>
    </main>
  );

  return (
    <div className={`cx-shell ${mobileChat ? 'cx-chat-open' : ''}`}>
      {sidebar}
      {activeRoom ? threadView : hero}
      {panel}

      <Modal open={showNewChat} onClose={() => setShowNewChat(false)} title="New conversation" maxWidth={440}>
        <p className="text-muted" style={{ fontSize: 12.5, marginTop: 0 }}>
          {portal === 'student'
            ? 'You can message active classmates in your school, your teachers and the school office. Groups must include a teacher.'
            : 'Search for a colleague, student or family contact you are permitted to message.'}
        </p>
        <input placeholder="Search by name…" value={contactQuery} onChange={e => searchContacts(e.target.value)} autoFocus />
        <div style={{ maxHeight: 300, overflowY: 'auto', marginTop: 10 }}>
          {searching && <div className="spinner spinner-sm" style={{ margin: 16 }} />}
          {!searching && contactsError && <div style={{ color: 'var(--danger)', padding: 16, fontSize: 13 }}>{contactsError}</div>}
          {!searching && !contactsError && contactQuery && contacts.length === 0 && (
            <div className="text-muted" style={{ padding: 16, fontSize: 13 }}>No one matched that search.</div>
          )}
          {!searching && !contactQuery && (
            <div className="text-muted" style={{ padding: 16, fontSize: 13 }}>Type a name to see who you can message.</div>
          )}
          {contacts.map(c => (
            <div key={`${c.userType}:${c.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 4px', borderBottom: '1px solid var(--divider)' }}>
              <Avatar src={c.avatar} name={c.name} size={36} online={c.online} showDot />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                <div className="text-muted" style={{ fontSize: 12 }}>{c.roleLabel || c.role || c.userType}</div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => openConversation(c)}>Message</button>
            </div>
          ))}
        </div>
      </Modal>

      <Modal open={showGroup} onClose={() => setShowGroup(false)} title="Create group or channel" maxWidth={440}>
        <label className="cx-field-label">Name</label>
        <input value={groupForm.name} onChange={e => setGroupForm({ ...groupForm, name: e.target.value })} placeholder="e.g. Grade 10 Section A" />
        <div className="flex gap-2" style={{ marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <label className="cx-field-label">Type</label>
            <select value={groupForm.type} onChange={e => setGroupForm({ ...groupForm, type: e.target.value })}>
              <option value="group">Group — everyone can chat</option>
              <option value="channel">Channel — announcements</option>
            </select>
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <label className="cx-field-label">Description (optional)</label>
          <textarea rows={2} value={groupForm.description} onChange={e => setGroupForm({ ...groupForm, description: e.target.value })} />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginTop: 12 }}>
          <input type="checkbox" checked={groupForm.isPublic} onChange={e => setGroupForm({ ...groupForm, isPublic: e.target.checked })} style={{ width: 'auto' }} />
          Public — anyone in the school can find and join
        </label>
        {portal === 'student' && (
          <p className="text-muted" style={{ fontSize: 12, marginTop: 8 }}>
            A student group must include a teacher. Direct messages between two students are available separately and are covered by the school safety process.
          </p>
        )}
        {groupError && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{groupError}</div>}
        <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn btn-ghost" onClick={() => setShowGroup(false)}>Cancel</button>
          <button className="btn btn-primary" onClick={createGroup} disabled={!groupForm.name.trim()}>Create</button>
        </div>
      </Modal>

      <Modal open={!!reportTarget} onClose={closeReport} title={reportSent ? 'Report received' : 'Report a message'} maxWidth={480}>
        {reportSent ? (
          <div className="cx-report-success">
            <div className="cx-report-success-icon"><Icon name="checkCircle" size={28} /></div>
            <h3>Thank you for speaking up</h3>
            <p>{reportSent}</p>
            <p className="text-muted">The other student is not told who reported the message. You can keep using Connect normally.</p>
            <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn btn-primary" onClick={closeReport}>Done</button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Reports go only to authorized school reviewers. You do not need to share more than you are comfortable with.
            </p>
            {reportTarget && (
              <div className="cx-report-preview">
                <b>{reportTarget.senderName || 'Message'}</b>
                <span>{previewOf(reportTarget)}</span>
              </div>
            )}
            <label className="cx-field-label">What is the concern?</label>
            <select value={reportCategory} onChange={e => setReportCategory(e.target.value)} disabled={reportBusy}>
              {(community?.categories?.length ? community.categories : FALLBACK_REPORT_CATEGORIES).map(category => (
                <option key={category.value} value={category.value}>{category.label}</option>
              ))}
            </select>
            <label className="cx-field-label" style={{ marginTop: 10 }}>What happened? (optional)</label>
            <textarea
              rows={3}
              value={reportExplanation}
              onChange={e => setReportExplanation(e.target.value)}
              placeholder="Add context that would help a reviewer understand the conversation."
              maxLength={1000}
              disabled={reportBusy}
            />
            <label className="cx-report-check">
              <input type="checkbox" checked={reportOngoing} onChange={e => setReportOngoing(e.target.checked)} disabled={reportBusy} />
              This is still happening or I am concerned for someone’s safety.
            </label>
            <div className="cx-report-confidential">
              <Icon name="lock" size={13} /> Your identity is visible only to authorized reviewers. The other student is not told who reported the message.
            </div>
            {reportError && <div className="cx-report-error" role="alert">{reportError}</div>}
            <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn btn-ghost" onClick={closeReport} disabled={reportBusy}>Cancel</button>
              <button className="btn btn-primary" onClick={submitReport} disabled={reportBusy}>
                {reportBusy ? 'Sending…' : 'Send report'}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal open={!!editModal} onClose={() => setEditModal(null)} title="Edit message" maxWidth={440}>
        <textarea rows={3} value={editContent} onChange={e => setEditContent(e.target.value)} />
        <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn btn-ghost" onClick={() => setEditModal(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={editMessage}>Save</button>
        </div>
      </Modal>

      <Modal open={clearOpen} onClose={() => setClearOpen(false)} title="Conversation settings" maxWidth={400}>
        <p className="text-muted" style={{ fontSize: 13, marginTop: 0 }}>
          Clearing removes every message in this conversation for all members. Only the owner or a group admin can do this.
        </p>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost" onClick={() => setClearOpen(false)}>Cancel</button>
          <button className="btn btn-danger" onClick={clearRoom}>Clear conversation</button>
        </div>
      </Modal>
    </div>
  );
}

export default function Connect() {
  return <ConnectContent portal="student" />;
}
