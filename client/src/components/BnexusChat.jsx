import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import api, { authHeaders } from '../api';
import AiSendButton from './AiSendButton';
import ModelSelector from './ModelSelector';
import useVoiceSession from './useVoiceSession';
import BnexusVoiceOverlay from './BnexusVoice';
import Markdown from './studio/Markdown';
import toDisplayText from '../utils/displayText';
import './bnexus.css';

// The personal memory fields the user can edit. The server also learns a few of
// these automatically from explicit self-description ("call me Sam", "reply in
// Amharic", "remember that ...").
const DEFAULT_MEMORY = {
  name: '',
  preferredName: '',
  job: '',
  hobbies: '',
  goals: '',
  subjects: '',
  language: '',
  responseStyle: '',
  notes: '',
  model: '',
  facts: []
};

const MEMORY_FIELDS = [
  { key: 'name', label: 'Name', placeholder: 'Your full name' },
  { key: 'preferredName', label: 'Preferred name', placeholder: 'What should I call you?' },
  { key: 'job', label: 'Job / role', placeholder: 'e.g. Science teacher' },
  { key: 'goals', label: 'Goals', placeholder: 'What are you working towards?' },
  { key: 'hobbies', label: 'Interests', placeholder: 'e.g. football, reading' },
  { key: 'subjects', label: 'Subjects', placeholder: 'e.g. physics, mathematics' }
];

const MEMORY_LANGUAGES = [
  'Amharic', 'Afaan Oromoo', 'English', 'Spanish', 'French', 'Arabic',
  'Somali', 'Tigrinya', 'Swahili', 'German', 'Italian', 'Chinese', 'Hindi'
];

const MEMORY_STYLES = [
  ['concise', 'Short and to the point'],
  ['detailed', 'Thorough, with explanation'],
  ['step-by-step', 'Step by step'],
  ['bullets', 'Short bullet points'],
  ['simple', 'Simple, plain language'],
  ['formal', 'Formal, professional tone'],
  ['friendly', 'Warm, friendly tone']
];

function memoryState(memory) {
  return {
    ...DEFAULT_MEMORY,
    ...memory,
    facts: Array.isArray(memory?.facts) ? memory.facts : []
  };
}

// Conversations are stored per user under one key. Each entry is a full thread
// ({ id, title, messages }) so follow-up questions stay in the SAME history
// until the user clicks "+ New Conversation". A legacy flat array is migrated
// into a single conversation on load.
function loadConversations(keyPrefix) {
  const key = `bnexus_history_${keyPrefix}`;
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    if (raw && Array.isArray(raw.conversations)) {
      // Normalise every stored thread. localStorage is user-writable, so an
      // entry without a `messages` array must be repaired here rather than
      // crashing the first `.map`/`.find` that touches it.
      const conversations = raw.conversations
        .filter(c => c && typeof c === 'object')
        .map(c => ({
          id: typeof c.id === 'string' && c.id ? c.id : `c_${Math.random().toString(36).slice(2, 8)}`,
          title: typeof c.title === 'string' ? c.title : '',
          messages: Array.isArray(c.messages) ? c.messages : []
        }));
      const current = typeof raw.current === 'string' && conversations.some(c => c.id === raw.current)
        ? raw.current
        : (conversations[0]?.id || null);
      return { conversations, current };
    }
    if (Array.isArray(raw)) {
      const conversations = raw.length
        ? [{ id: 'legacy', title: String(raw[0]?.content || '').slice(0, 40) || 'Conversation', messages: raw }]
        : [];
      return { conversations, current: conversations[0]?.id || null };
    }
  } catch {}
  return { conversations: [], current: null };
}

function persistConversations(keyPrefix, conversations, current) {
  try {
    localStorage.setItem(`bnexus_history_${keyPrefix}`, JSON.stringify({ conversations, current }));
  } catch {}
}

// BnexusAI chat workspace.
//
// The assistant bubble renders the backend's structured `blocks` (stats, table,
// insight, guide, denied, action) plus the process steps that produced them.
// Suggestion chips and quick actions come from the server's permission layer, so
// a student never sees a director-only action and a cafeteria manager never sees
// student-data actions -- the backend decides, not this component.
//
// Which Ollama model to use is decided by the page around this component: pass
// `model` (the ModelSelector handles loading favourites and persisting changes).
export default function BnexusChat({
  keyPrefix, userType = 'admin', model = '', embedded = false,
  onModelChange, statusNode = null
}) {
  const [messages, setMessages] = useState(() => {
    const s = loadConversations(keyPrefix);
    const c = s.conversations.find(x => x.id === s.current);
    return c ? c.messages : [];
  });
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [memory, setMemory] = useState(() => memoryState());
  const [showMemory, setShowMemory] = useState(false);
  const [conversations, setConversations] = useState(() => loadConversations(keyPrefix).conversations);
  const [convId, setConvId] = useState(() => loadConversations(keyPrefix).current);
  const [quickActions, setQuickActions] = useState([]);
  const [insights, setInsights] = useState([]);
  const [acting, setActing] = useState(null);
  const [streaming, setStreaming] = useState(null);
  // Incremented when a history item is clicked even if it is already active, so
  // reopening a thread always jumps to its latest message.
  const [scrollSignal, setScrollSignal] = useState(0);
  const chatRef = useRef(null);
  // The server's process steps ("Understanding request…", "Answering…") played as
  // an animation while the model starts generating — shown only before the first
  // token streams, never again after a finished answer.
  const [steps, setSteps] = useState(null);
  const stepsTimer = useRef(null);
  // The in-flight request (stream or confirm) holds an AbortController here so the
  // send button can become a red stop button and cancel it.
  const activeRef = useRef(null);
  const isBusy = typing || !!streaming;
  // History and memory now live in a slide-over drawer, so the chat box gets
  // the whole page and only the message list scrolls.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);

  // ---- Voice mode ----------------------------------------------------------
  const [voiceOpen, setVoiceOpen] = useState(false);
  // The recognised transcript is submitted through the IDENTICAL runText flow as
  // a typed question: same /bnexus endpoint, same auth, same conversation, same
  // capability rules. The voice session only adds listening + speaking.
  const voiceDeliverRef = useRef(() => {});
  voiceDeliverRef.current = (text) => runText(text, { fromVoice: true });
  const voice = useVoiceSession({ onSubmit: (text) => voiceDeliverRef.current(text) });
  // The active process step ("Understanding request…" / "Answering…") the server
  // streams while the model works — surfaced truthfully in the Thinking state.
  const voiceStep = (steps && steps.labels && steps.labels.length)
    ? steps.labels[Math.min(steps.done || 0, steps.labels.length - 1)]
    : '';
  const busyNow = typing || !!streaming;
  const busyNowRef = useRef(busyNow);
  const voiceOpenRef = useRef(false);
  voiceOpenRef.current = voiceOpen;

  const openVoice = () => {
    setVoiceOpen(true);
    if (typing || !!streaming) voice.syncToProcessing();
    else voice.activate();
  };

  const closeVoice = () => {
    setVoiceOpen(false);
    voice.teardown();
  };

  const onVoiceMic = () => {
    const s = voice.state;
    if (s === 'listening') voice.stopListening();
    else if (s === 'speaking') voice.interrupt();
    else voice.startListening();
  };

  // Voice assistant text comes from the live stream while tokens are flowing and
  // from the stored messages as soon as an answer has been finalised.
  const voiceAssistantText = streaming && streaming.text
    ? toDisplayText(streaming.text)
    : (messages[messages.length - 1] && messages[messages.length - 1].role === 'assistant'
      ? toDisplayText(messages[messages.length - 1].content)
      : '');

  // When voice mode is open and a request that started in TEXT mode finishes,
  // hand the completed reply to the voice session (spoken reply + ready state).
  useEffect(() => {
    const wasBusy = busyNowRef.current;
    busyNowRef.current = busyNow;
    if (!voiceOpen || !(wasBusy && !busyNow) || voice.state !== 'processing') return;
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant') voice.afterReply(last.content);
    else voice.onRequestCancel('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busyNow, voiceOpen]);

  const currentConv = conversations.find(c => c.id === convId) || null;
  const history = currentConv ? currentConv.messages : [];

  const stopSteps = () => {
    if (stepsTimer.current) { clearInterval(stepsTimer.current); stepsTimer.current = null; }
  };

  useEffect(() => () => stopSteps(), []);

  // Animate the process steps (one every ~500ms) while we wait for the model's
  // first token — this is the "Understanding request… / Answering…" the user
  // expects to see before the answer starts streaming.
  const startSteps = (labels) => {
    stopSteps();
    if (!labels || !labels.length) { setSteps(null); return; }
    setSteps({ labels, done: 0 });
    stepsTimer.current = setInterval(() => {
      setSteps(s => (s && s.done < s.labels.length ? { ...s, done: s.done + 1 } : s));
    }, 500);
  };

  // Persist the conversation list + active id. Every exchange writes into the
  // CURRENT conversation, so the whole chat stays under one history.
  const applyConversations = (next, nextId) => {
    setConversations(next);
    setConvId(nextId);
    persistConversations(keyPrefix, next, nextId);
  };

  // Record a user↔assistant exchange in the active conversation, creating it on
  // the first message of a session. Returns the conversation id and whether this
  // exchange opened a fresh thread (so the caller can have the AI name it).
  const appendExchange = (userText, reply) => {
    let conv = conversations.find(c => c.id === convId) || null;
    let nextId = convId;
    if (!conv) {
      conv = { id: `c${Date.now()}`, title: '', messages: [] };
      nextId = conv.id;
    }
    const wasEmpty = conv.messages.length === 0;
    // Provisional title from the first question; the AI renames the thread right
    // after the first reply (nameConversation), so an entry is never blank while
    // the model is still thinking.
    const title = conv.title || String(userText).slice(0, 40) || 'Conversation';
    const updated = { ...conv, title, messages: [...conv.messages, { role: 'user', content: userText }, { role: 'assistant', content: reply }] };
    applyConversations([updated, ...conversations.filter(c => c.id !== conv.id)], nextId);
    return { id: nextId, wasEmpty };
  };

  // Ask the model to name the thread from its first exchange and store the title
  // on the conversation. Any failure is silent: the provisional title stays.
  const nameConversation = (id, userText, reply) => {
    api.post('/bnexus', { action: 'title', model, firstUser: userText, firstAssistant: reply })
      .then(res => {
        const title = res.data && res.data.title ? String(res.data.title).trim() : '';
        if (!title) return;
        setConversations(prev => prev.map(c => (c.id === id ? { ...c, title } : c)));
      })
      .catch(() => {});
  };

  // Opening a saved conversation (or adding an exchange) must land on the
  // latest message at the bottom of the thread, never on the oldest one.
  useLayoutEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    // The chat surface uses CSS `scroll-behavior: smooth`; override it briefly
    // so opening a long saved thread lands at the end immediately instead of
    // animating (or stalling) through thousands of pixels.
    const previousBehavior = el.style.scrollBehavior;
    el.style.scrollBehavior = 'auto';
    try {
      if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
      else el.scrollTop = el.scrollHeight;
    } finally {
      if (previousBehavior) el.style.scrollBehavior = previousBehavior;
      else el.style.removeProperty('scroll-behavior');
    }
  }, [convId, messages, scrollSignal]);

  // Switch to another stored conversation.
  const openConversation = (id) => {
    if (isBusy) return;
    const conv = conversations.find(c => c.id === id);
    if (!conv) return;
    setConvId(id);
    setMessages(conv.messages);
    setScrollSignal(n => n + 1);
    setSidebarOpen(false);
    stopSteps();
    setSteps(null);
  };

  // Keep localStorage in sync with what is on screen. Persisting in an effect
  // (rather than at every call site) means an AI-renamed title is saved too,
  // without the call site needing the freshest convId.
  useEffect(() => {
    persistConversations(keyPrefix, conversations, convId);
  }, [conversations, convId, keyPrefix]);

  useEffect(() => {
    api.post('/bnexus', { action: 'load_memory' }).then(res => {
      if (res.data.memory) setMemory(memoryState(res.data.memory));
    }).catch(() => {});
    api.post('/bnexus', { action: 'quick_actions' }).then(res => {
      if (Array.isArray(res.data.actions)) setQuickActions(res.data.actions);
    }).catch(() => {});
    api.post('/bnexus', { action: 'insights' }).then(res => {
      if (Array.isArray(res.data.items)) setInsights(res.data.items);
    }).catch(() => {});
  }, []);

  const beginRequest = () => {
    const controller = new AbortController();
    activeRef.current = { controller, userStop: false };
    return controller;
  };

  const endRequest = (controller) => {
    if (activeRef.current && activeRef.current.controller === controller) activeRef.current = null;
  };

  // The send button doubles as "stop": one in-flight request at a time, and the
  // user must let it finish (or stop it) before the next question can be sent.
  const stop = () => {
    const active = activeRef.current;
    if (active) {
      active.userStop = true;
      active.controller.abort();
    }
  };

  // One round-trip through the engine. Used both for the plain chat flow and for
  // confirming a prepared action (re-sends the same message + the confirmation id).
  const ask = async (text, confirmId) => {
    const controller = beginRequest();
    const last20 = messages.concat([{ role: 'user', content: text }]).slice(-20);
    try {
      const res = await api.post('/bnexus', {
        message: text,
        model,
        history: last20,
        action: 'chat',
        confirmId
      }, { signal: controller.signal });
      return res.data;
    } finally {
      endRequest(controller);
    }
  };

  // Same round-trip, but over a server-sent-event stream so the reply reads out
  // token by token like `ollama run` in a terminal. The engine sends `prelude`
  // (metadata, before the model starts), then `token` events, then a final
  // `done`. When the model fails mid-stream the server sends `error` and the
  // prelude's `fallback` summary becomes the answer. Aborting the shared
  // `controller` (the red stop button) resolves with `{ stopped }`.
  const askStream = (text, controller) => new Promise((resolve, reject) => {
    const userStop = () => !!(activeRef.current && activeRef.current.controller === controller && activeRef.current.userStop);
    let watchdog = setTimeout(() => controller.abort(), 120000);
    const resetWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => controller.abort(), 120000);
    };
    let finished = false;
    const finish = (val) => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      resolve(val);
    };
    const fail = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      reject(err);
    };
    let replyText = '';
    let streamed = false;
    let evMeta = {};
    const base = api.defaults.baseURL.replace(/\/+$/, '');

    fetch(`${base}/bnexus`, {
      method: 'POST',
      credentials: 'include',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      signal: controller.signal,
      body: JSON.stringify({
        action: 'chat',
        message: text,
        model,
        history: [...history, { role: 'user', content: text }].slice(-20),
        stream: true
      })
    }).then(async (res) => {
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        const err = new Error(body || `HTTP ${res.status}`);
        err.response = { data: { error: body || 'Sorry, an error occurred. Please try again.' } };
        throw err;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = pending.indexOf('\n\n')) !== -1) {
          const event = pending.slice(0, sep);
          pending = pending.slice(sep + 2);
          const line = event.split('\n').find(l => l.startsWith('data: '));
          if (!line) continue;
          let obj;
          try { obj = JSON.parse(line.slice(6)); } catch { continue; }
          resetWatchdog();
          if (obj.type === 'prelude') {
            streamed = true;
            evMeta = {
              online: obj.online,
              tool: toDisplayText(obj.tool),
              denied: false,
              blocks: Array.isArray(obj.blocks) ? obj.blocks : [],
              process: Array.isArray(obj.process) ? obj.process.map(toDisplayText) : [],
              pendingConfirmation: null,
              requestedText: text,
              fallback: toDisplayText(obj.fallback)
            };
            setTyping(false);
            setStreaming({ text: '', meta: evMeta });
            startSteps(evMeta.process || []);
          } else if (obj.type === 'token') {
            const isFirst = !replyText;
            replyText += toDisplayText(obj.delta);
            const current = replyText;
            setStreaming(prev => (prev ? { ...prev, text: current } : prev));
            if (isFirst) { stopSteps(); setSteps(null); }
          } else if (obj.type === 'done') {
            if (streamed) {
              if (obj.payload) {
                const r = narrateWithoutData(obj.payload.reply || '', evMeta.fallback);
                finish({ streamed: true, meta: { ...evMeta, reply: r, offlineNote: obj.payload.offlineNote }, reply: r });
              } else {
                const r = narrateWithoutData(replyText, evMeta.fallback);
                finish({ streamed: true, meta: { ...evMeta, reply: r }, reply: r });
              }
            } else {
              finish({ data: obj.payload });
            }
          } else if (obj.type === 'error') {
            finish({ streamed: true, meta: { ...evMeta, online: false, reply: evMeta.fallback || '', offlineNote: obj.error }, reply: evMeta.fallback || '' });
          }
        }
      }
      const r = narrateWithoutData(replyText, evMeta.fallback);
      if (streamed) finish({ streamed: true, meta: { ...evMeta, reply: r }, reply: r });
      else fail(new Error('The answer stream ended unexpectedly.'));
    }).catch((err) => {
      if (err && err.name === 'AbortError') {
        if (userStop()) {
          return finish({ stopped: true, reply: replyText, meta: streamed ? evMeta : null });
        }
        const e = new Error('The model took too long to respond.');
        e.response = { data: { error: e.message } };
        return fail(e);
      }
      fail(err);
    });
  });

  const finalize = (data, userText) => {
    setMessages(m => [...m, assistantMsg(data, userText)]);
    const appended = appendExchange(userText, data.reply || '');
    setStreaming(null);
    setTyping(false);
    stopSteps();
    setSteps(null);
    return appended;
  };

  const send = async () => {
    if (isBusy) return;
    const text = input.trim();
    if (!text) return;
    setInput('');
    await runText(text, { fromVoice: false });
  };

  // One question through the engine, appending the user turn and streaming the
  // answer. `fromVoice` turns on the spoken reply for the completed answer and
  // routes error/stop outcomes into the voice state machine instead of just the
  // conversation. This is the ONLY path that talks to the backend for either
  // input method.
  const runText = async (text, { fromVoice = false } = {}) => {
    const cleaned = String(text || '').trim();
    if (isBusy || !cleaned) return;
    setMessages(m => [...m, { role: 'user', content: cleaned }]);
    setTyping(true);
    setStreaming(null);
    stopSteps();
    setSteps(null);
    const controller = beginRequest();
    // Voice handlers only fires while voice mode is still open — closing it
    // mid-request keeps the stream running into the text chat but never speaks.
    const voiceActive = fromVoice && voiceOpenRef.current;
    try {
      const result = await askStream(cleaned, controller);
      if (result.stopped) {
        // User pressed stop: keep whatever was already generated, if anything.
        const reply = result.reply || '';
        if (result.meta && reply.trim()) {
          setMessages(m => [...m, assistantMsg({ ...result.meta, reply }, cleaned)]);
        }
        appendExchange(cleaned, reply);
        if (voiceActive) voice.onRequestCancel(reply);
      } else if (result.streamed) {
        const { id, wasEmpty } = finalize({ ...result.meta, reply: result.reply }, cleaned);
        if (wasEmpty) nameConversation(id, cleaned, result.reply);
        if (voiceActive) voice.afterReply(result.reply);
      } else {
        const { id, wasEmpty } = finalize(result.data, cleaned);
        if (wasEmpty) nameConversation(id, cleaned, result.data.reply || '');
        if (voiceActive) voice.afterReply(result.data.reply || '');
      }
    } catch (err) {
      const d = err.response?.data || {};
      const content = d.error || 'Sorry, an error occurred. Please try again.';
      setMessages(m => [...m, { role: 'assistant', content }]);
      appendExchange(cleaned, content);
      if (voiceActive) voice.onRequestError(content);
    } finally {
      endRequest(controller);
      setStreaming(null);
      setTyping(false);
      stopSteps();
      setSteps(null);
      // The server may have learned something from this turn ("call me Sam").
      // Refresh the local copy so the Memory & Personalization panel is current.
      api.post('/bnexus', { action: 'load_memory' }).then(res => {
        if (res.data.memory) setMemory(memoryState(res.data.memory));
      }).catch(() => {});
    }
  };

  const confirmAction = async (item) => {
    if (acting || isBusy) return;
    setActing(item.id);
    setTyping(true);
    const controller = beginRequest();
    try {
      const data = await ask(item.message, item.id);
      setMessages(m => [...m, assistantMsg(data, item.message)]);
      appendExchange(item.message, data.reply || '');
    } catch (err) {
      // A deliberate stop is silent — the flow just returns to normal.
      if (!(activeRef.current && activeRef.current.controller === controller && activeRef.current.userStop)) {
        const d = err.response?.data || {};
        setMessages(m => [...m, { role: 'assistant', content: d.error || 'Sorry, that confirmation could not be processed.' }]);
      }
    } finally { endRequest(controller); setTyping(false); setActing(null); }
  };

  const assistantMsg = (data, userText) => ({
    role: 'assistant',
    content: toDisplayText(data.reply),
    meta: {
      online: data.online,
      tool: toDisplayText(data.tool),
      denied: data.denied,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      process: Array.isArray(data.process) ? data.process.map(toDisplayText) : [],
      pendingConfirmation: data.pendingConfirmation && typeof data.pendingConfirmation === 'object'
        ? { ...data.pendingConfirmation, summary: toDisplayText(data.pendingConfirmation.summary) }
        : null,
      requestedText: userText,
      offlineNote: data.offlineNote == null ? '' : toDisplayText(data.offlineNote)
    }
  });

  const newConversation = () => {
    if (isBusy) return;
    stopSteps();
    setSteps(null);
    const conv = { id: `c${Date.now()}`, title: '', messages: [] };
    applyConversations([conv, ...conversations], conv.id);
    setMessages([]);
    setSidebarOpen(false);
  };

  const saveMemory = async () => {
    try {
      const res = await api.post('/bnexus', { action: 'save_memory', memory });
      if (res.data.memory) setMemory(memoryState(res.data.memory));
      setShowMemory(false);
    } catch {}
  };

  const forgetMemory = async () => {
    if (!window.confirm('Clear everything BnexusAI remembers about you?')) return;
    try {
      const res = await api.post('/bnexus', { action: 'clear_memory' });
      setMemory(memoryState(res.data.memory));
    } catch {}
  };

  const actionChips = (quickActions.length ? quickActions : fallbackActions(userType))
    .filter(a => toDisplayText(a && a.label));

  return (
    <div className={embedded ? 'bnexus-container bnexus-embedded' : 'bnexus-container'}>
      {sidebarOpen && (
        <button
          type="button"
          className="bnexus-scrim"
          aria-label="Close chat history"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className={`bnexus-sidebar${sidebarOpen ? ' is-open' : ''}`} aria-label="Chat history">
        <div className="bnexus-sidebar-head">
          <div className="bnexus-logo">
            <span className="bnexus-n">N</span>
            <span className="bnexus-name">BNEXUSAI</span>
          </div>
          <button className="bnexus-toggle" title="Close history" onClick={() => setSidebarOpen(false)}>«</button>
        </div>
        <button className="btn btn-new" onClick={newConversation}>+ New Conversation</button>
        <button className="btn btn-ghost" onClick={() => { setShowMemory(true); setSidebarOpen(false); }}>Memory & Personalization</button>
        <div className="bnexus-history">
          <h4>History</h4>
          {conversations.length === 0 && <p className="text-muted" style={{ fontSize: 13 }}>No conversations yet.</p>}
          {conversations.map((c) => (
            <div
              className={c.id === convId ? 'hist-item hist-item-active' : 'hist-item'}
              key={c.id}
              onClick={() => openConversation(c.id)}
            >
              {c.title || String((c.messages.find(m => m.role === 'user') || {}).content || '').slice(0, 40) || 'Conversation'}
            </div>
          ))}
        </div>
      </aside>

      <main className="bnexus-main">
        <div className="bnexus-topbar">
          <button
            type="button"
            className="bnexus-toggle"
            title="Chat history and new conversation"
            aria-label="Open chat history"
            onClick={() => setSidebarOpen(o => !o)}
          >
            ☰
          </button>
          <div className="bnexus-topbar-brand">
            <span className="bnexus-n bnexus-n-sm">N</span>
            <span className="bnexus-name">BNEXUSAI</span>
          </div>
          <span className="bnexus-topbar-thread">
            {currentConv?.title || String((messages.find(m => m.role === 'user') || {}).content || '').slice(0, 48) || 'New conversation'}
          </span>
          <button
            type="button"
            className="bnexus-topbar-new"
            onClick={newConversation}
            disabled={isBusy}
            title="New conversation"
          >
            + New
          </button>
        </div>
        <div className="bnexus-chat" ref={chatRef}>
          {messages.length === 0 && (
            <div className="bnexus-empty text-center">
              <div className="bnexus-n" style={{ width: 60, height: 60, fontSize: 28 }}>N</div>
              <h3>How can I help you?</h3>
              <p className="text-muted">
                {userType === 'student'
                  ? 'I run on this school\'s real data. Ask about your marks and what to study, get homework help, or ask how anything in EduOS One works.'
                  : 'I hold the whole school in view. Ask about marks, exams and performance, get insights, or ask how anything in EduOS One works.'}
              </p>
              {insights.length > 0 && (
                <div className="bnexus-insights">
                  {insights.slice(0, 4).map((it, index) => {
                    const tone = toDisplayText(it && it.tone) || 'info';
                    const title = toDisplayText(it && it.title);
                    const body = toDisplayText(it && it.body);
                    const prompt = toDisplayText(it && it.prompt) || title;
                    return (
                      <button
                        key={toDisplayText(it && it.id) || index}
                        className={`bnexus-insight-card tone-${tone}`}
                        disabled={isBusy}
                        onClick={() => runText(prompt)}
                      >
                        <span className="bnexus-insight-title">{title}</span>
                        <span className="bnexus-insight-body">{body}</span>
                        <span className="bnexus-insight-cta">Ask BnexusAI</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'msg user' : 'msg ai'}>
              {m.role === 'user' ? toDisplayText(m.content) : <Markdown>{toDisplayText(m.content)}</Markdown>}
              {m.meta && <AssistantMeta meta={m.meta} confirm={confirmAction} busy={acting === m.meta.pendingConfirmation?.id} />}
            </div>
          ))}
          {typing && !streaming && <TypingIndicator />}
          {streaming && !streaming.text && (
            <div className="bnexus-streaming-thinking">
              <ThinkingSteps labels={(steps && steps.labels) || []} done={(steps && steps.done) || 0} />
            </div>
          )}
          {streaming && streaming.text && (
            <div className="msg ai">
              <Markdown>{toDisplayText(streaming.text)}</Markdown>
              <span className="bnexus-caret" />
              {streaming.meta && <AssistantMeta meta={streaming.meta} confirm={confirmAction} />}
            </div>
          )}
        </div>
        {actionChips.length > 0 && (
          <div className={`bnexus-suggestions${suggestionsOpen ? ' is-open' : ''}`} role="group" aria-label="Suggested prompts">
            {actionChips.map((a, i) => {
              const label = toDisplayText(a && a.label);
              const prompt = toDisplayText(a && (a.prompt || a.hint)) || label;
              return (
                <button
                  key={toDisplayText(a && a.tool) || i}
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title={prompt}
                  onClick={() => { setInput(prompt); setSuggestionsOpen(false); }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        <div className="bnexus-composer">
          <div className="bnexus-input">
            {!voiceOpen && (
              <button
                className="bnexus-mic-btn"
                type="button"
                onClick={openVoice}
                aria-label="Talk to BnexusAI (voice mode)"
                title="Talk to BnexusAI"
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
                  <path d="M12 18v4" />
                  <path d="M8 22h8" />
                </svg>
              </button>
            )}
            <input
              placeholder="Ask BnexusAI anything..."
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') send(); }}
            />
            <AiSendButton busy={isBusy} onSend={send} onStop={stop} />
          </div>
          <div className="bnexus-composer-meta">
            {onModelChange && <ModelSelector compact onChange={onModelChange} label="Model" />}
            {actionChips.length > 0 && (
              <button
                type="button"
                className={`bnexus-meta-btn${suggestionsOpen ? ' is-active' : ''}`}
                onClick={() => setSuggestionsOpen(o => !o)}
                aria-expanded={suggestionsOpen}
              >
                Prompts
              </button>
            )}
            <button type="button" className="bnexus-meta-btn" onClick={() => setShowMemory(true)}>Memory</button>
            {statusNode}
          </div>
        </div>
      </main>

      {showMemory && (
        <div className="modal-overlay" style={{ alignItems: 'flex-start', overflowY: 'auto', padding: '32px 16px' }} onClick={() => setShowMemory(false)}>
          <div className="modal glass bnexus-memory-modal" onClick={e => e.stopPropagation()}>
            <h3 style={{ marginBottom: 6 }}>Memory & Personalization</h3>
            <p className="text-muted bnexus-memory-intro">
              BnexusAI uses this to greet you, match your language and answer style, and keep your
              goals in view. It never changes what you are allowed to do.
            </p>

            <div className="bnexus-memory-grid">
              {MEMORY_FIELDS.map(field => (
                <div key={field.key}>
                  <label className="lb">{field.label}</label>
                  <input
                    value={toDisplayText(memory[field.key])}
                    placeholder={field.placeholder}
                    onChange={e => setMemory({ ...memory, [field.key]: e.target.value })}
                  />
                </div>
              ))}

              <div>
                <label className="lb">Reply language</label>
                <select
                  value={toDisplayText(memory.language)}
                  onChange={e => setMemory({ ...memory, language: e.target.value })}
                >
                  <option value="">No preference</option>
                  {memory.language && !MEMORY_LANGUAGES.includes(memory.language) && (
                    <option value={toDisplayText(memory.language)}>{toDisplayText(memory.language)}</option>
                  )}
                  {MEMORY_LANGUAGES.map(language => (
                    <option key={language} value={language}>{language}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="lb">Answer style</label>
                <select
                  value={toDisplayText(memory.responseStyle)}
                  onChange={e => setMemory({ ...memory, responseStyle: e.target.value })}
                >
                  <option value="">No preference</option>
                  {memory.responseStyle && !MEMORY_STYLES.some(([value]) => value === memory.responseStyle) && (
                    <option value={toDisplayText(memory.responseStyle)}>{toDisplayText(memory.responseStyle)}</option>
                  )}
                  {MEMORY_STYLES.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="bnexus-memory-notes">
              <label className="lb">Notes</label>
              <textarea
                rows={3}
                value={toDisplayText(memory.notes)}
                placeholder="Anything else you want me to keep in mind."
                onChange={e => setMemory({ ...memory, notes: e.target.value })}
              />
            </div>

            {Array.isArray(memory.facts) && memory.facts.length > 0 && (
              <div className="bnexus-memory-facts">
                <span className="lb">Learned automatically</span>
                <ul>
                  {memory.facts.map((fact, index) => <li key={`${index}-${toDisplayText(fact)}`}>{toDisplayText(fact)}</li>)}
                </ul>
              </div>
            )}

            <div className="bnexus-memory-actions">
              <button className="btn btn-ghost" onClick={forgetMemory}>Forget everything</button>
              <div className="flex gap-2">
                <button className="btn btn-ghost" onClick={() => setShowMemory(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveMemory}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {voiceOpen && (
        <BnexusVoiceOverlay
          state={voice.state}
          error={voice.error}
          interim={voice.interim}
          captured={voice.captured}
          assistantText={voiceAssistantText}
          level={voice.level}
          speaking={voice.speaking}
          paused={voice.paused}
          speechEnabled={voice.speechEnabled}
          continuous={voice.continuous}
          lang={voice.lang}
          voices={voice.voices}
          voiceURI={voice.voiceURI}
          summaryOnly={voice.summaryOnly}
          busyStep={voiceStep}
          available={voice.available}
          devices={voice.devices}
          micDeviceId={voice.micDeviceId}
          intro={voice.intro}
          onMic={onVoiceMic}
          onCancel={voice.cancelListening}
          onPause={voice.pause}
          onResume={voice.resume}
          onStopSpeaking={voice.stopSpeaking}
          onStopProcessing={stop}
          onSpeakFull={voice.speakFull}
          onToggleSpeech={() => voice.setSpeechEnabled(!voice.speechEnabled)}
          onToggleContinuous={() => voice.setContinuous(!voice.continuous)}
          onLang={voice.setLang}
          onVoiceURI={voice.setVoiceURI}
          onMicDevice={voice.selectMic}
          onSendText={(text) => { voice.syncToProcessing(); voiceDeliverRef.current(text); }}
          onClose={closeVoice}
        />
      )}
    </div>
  );
}

// Shared animated steps list. `labels` are the server's own process steps
// ("Understanding request…", "Answering…"); when the server sent none, generic
// steps keep the wait readable. Steps tick from `done`, and the active step
// keeps a wave pulsing until the real reply starts streaming.
const GENERIC_STEPS = [
  'Understanding your question',
  'Thinking through the answer',
  'Checking EduOS One data',
  'Writing the answer'
];

function ThinkingSteps({ labels, done = 0, active }) {
  const steps = Array.isArray(labels) && labels.length ? labels.map(toDisplayText).filter(Boolean) : GENERIC_STEPS;
  const current = active !== undefined ? active : Math.min(done, steps.length - 1);
  return (
    <div className="ai-thinking">
      <div className="ai-thinking-head">
        <span className="ai-orb" />
        <span>BnexusAI is working</span>
      </div>
      <ul className="ai-thinking-steps">
        {steps.map((step, i) => (
          <li key={i} className={`${i < done ? 'is-done' : ''}${i === current ? ' is-active' : ''}`}>
            <span className="ai-step-icon">
              {i < done ? '✓' : i === current ? <span className="ai-spinner" /> : null}
            </span>
            <span>{step}</span>
            {i === current && (
              <span className="ai-wave"><i /><i /><i /></span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Pre-prelude "working" bubble: ticks the generic steps on a timer until the
// server sends its own process labels with the stream's prelude.
function TypingIndicator() {
  const [done, setDone] = useState(0);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setActive(p => {
        if (p >= GENERIC_STEPS.length - 1) return p;
        setDone(p + 1);
        return p + 1;
      });
    }, 800);
    return () => clearInterval(id);
  }, []);

  return <ThinkingSteps labels={GENERIC_STEPS} done={done} active={active} />;
}

function fallbackActions(userType) {
  return userType === 'student'
    ? [
        { label: 'My marks & advice', hint: 'What are my marks and which subject should I focus on?' },
        { label: 'How to use EduOS One', hint: 'How do I use the Study Planner and Practice Quiz?' },
        { label: 'Homework help', hint: 'Help me understand today\'s lesson on (topic)' }
      ]
    : [
        { label: 'School performance', hint: 'Summarise the school\'s performance for me' },
        { label: 'At-risk students', hint: 'Which students are struggling and what can I do?' },
        { label: 'Lesson plan help', hint: 'Help me build a lesson plan for grade 9' }
      ];
}

function formatGeneratedAt(value) {
  const text = toDisplayText(value);
  if (!text) return '';
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString();
}

export function AssistantMeta({ meta, confirm, busy }) {
  if (!meta || typeof meta !== 'object') return null;
  const blocks = Array.isArray(meta.blocks) ? meta.blocks : [];
  const pending = meta.pendingConfirmation;
  return (
    <div className="bnexus-meta">
      {meta.offlineNote && <p className="bnexus-offline-note"><Markdown inline>{toDisplayText(meta.offlineNote)}</Markdown></p>}
      {blocks.map((block, i) => <Block key={i} block={block} />)}
      {pending && typeof pending === 'object' && (
        <div className="bnexus-confirm">
          <p><Markdown inline>{toDisplayText(pending.summary)}</Markdown></p>
          <button
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => confirm({ id: pending.id, message: toDisplayText(meta.requestedText) })}
          >
            {busy ? 'Confirming…' : 'Confirm & proceed'}
          </button>
        </div>
      )}
    </div>
  );
}

export function Block({ block }) {
  if (!block || typeof block !== 'object') return null;
  switch (block.type) {
    case 'stats': {
      const items = Array.isArray(block.items) ? block.items : [];
      return (
        <div className="bnexus-blocks bnexus-stats">
          {items.filter((it) => it && typeof it === 'object').map((it, i) => (
            <div className="stat" key={i}>
              <span className="stat-value">{toDisplayText(it.value) || '—'}</span>
              <span className="stat-label">{toDisplayText(it.label)}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'table': {
      const columns = Array.isArray(block.columns) ? block.columns : [];
      const rows = Array.isArray(block.rows) ? block.rows : [];
      return (
        <div className="bnexus-table-wrap">
          {block.title && <h5><Markdown inline>{toDisplayText(block.title)}</Markdown></h5>}
          <table className="bnexus-table">
            <thead><tr>{columns.map((c, i) => <th key={i}><Markdown inline>{toDisplayText(c)}</Markdown></th>)}</tr></thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>{(Array.isArray(row) ? row : []).map((cell, j) => <td key={j}><Markdown inline>{toDisplayText(cell)}</Markdown></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'insight': {
      const lines = Array.isArray(block.lines) ? block.lines : [];
      const tone = toDisplayText(block.tone) || 'info';
      return (
        <div className={`bnexus-insight tone-${tone}`}>
          {block.title && <strong><Markdown inline>{toDisplayText(block.title)}</Markdown></strong>}
          {lines.map((line, i) => <p key={i}><Markdown inline>{toDisplayText(line)}</Markdown></p>)}
        </div>
      );
    }
    case 'denied':
      return (
        <div className="bnexus-denied">
          {block.title && <strong><Markdown inline>{toDisplayText(block.title)}</Markdown></strong>}
          <p><Markdown inline>{toDisplayText(block.body)}</Markdown></p>
        </div>
      );
    case 'guide':
      return (
        <div className="bnexus-guide">
          {block.title && <strong><Markdown inline>{toDisplayText(block.title)}</Markdown></strong>}
          {toDisplayText(block.body).split('\n').filter(Boolean).map((line, i) => <p key={i}><Markdown inline>{line}</Markdown></p>)}
        </div>
      );
    case 'report': {
      const sections = Array.isArray(block.sections) ? block.sections : [];
      const metaLine = [
        toDisplayText(block.role),
        formatGeneratedAt(block.generatedAt)
      ].filter(Boolean).join(' · ');
      return (
        <div className="bnexus-report">
          {block.title && <strong><Markdown inline>{toDisplayText(block.title)}</Markdown></strong>}
          <p className="bnexus-report-meta">{metaLine}</p>
          {sections.filter((section) => section && typeof section === 'object').map((section, i) => {
            const childBlocks = Array.isArray(section.blocks) ? section.blocks : [];
            return (
              <section key={i} className="bnexus-report-section">
                <h6><Markdown inline>{toDisplayText(section.title)}</Markdown></h6>
                {section.summary && <p><Markdown inline>{toDisplayText(section.summary)}</Markdown></p>}
                {childBlocks.map((b, j) => <Block key={j} block={b} />)}
              </section>
            );
          })}
        </div>
      );
    }
    case 'action': {
      const actions = Array.isArray(block.actions) ? block.actions.filter((a) => a && typeof a === 'object') : [];
      return (
        <div className="bnexus-action">
          {block.title && <strong><Markdown inline>{toDisplayText(block.title)}</Markdown></strong>}
          <p><Markdown inline>{toDisplayText(block.body)}</Markdown></p>
          {actions.map((a, i) => ['link', 'download'].includes(toDisplayText(a.kind)) ? (
            <a
              key={i}
              className="btn btn-primary btn-sm"
              href={toDisplayText(a.href)}
              download={toDisplayText(a.kind) === 'download' ? toDisplayText(a.filename) : undefined}
            >
              {toDisplayText(a.label)} →
            </a>
          ) : (
            <button key={i} className="btn btn-primary btn-sm" onClick={a.onClick || (() => {})}>{toDisplayText(a.label)}</button>
          ))}
        </div>
      );
    }
    default:
      return null;
  }
}

// Some local models answer a data request with a generic "I'm just an AI, no
// access" refusal instead of using the data the backend already retrieved for
// them. When the engine gave us a real fallback summary, swap such narrations
// for that summary so the user still sees their numbers.
function narrateWithoutData(text, fallback) {
  const answer = toDisplayText(text);
  const safeFallback = toDisplayText(fallback);
  if (!safeFallback || !answer) return answer;
  return /(no (?:direct )?access(?: to)?|without (?:direct )?access|(?:don'?t|do not|can'?t|cannot) (?:have|get) (?:direct )?access|please log (?:in| into)|log into your|check your (?:report card|marks|account|profile|portal)|i am (?:just|only|merely|simply) an? (?:ai|bot|chatbot|artificial intelligence)|as (?:an|a) artificial intelligence|(?:created|developed|made|built|trained) by (?:openai|microsoft|google|anthropic|meta|deepseek)|i(?:'m| am) (?:a|an) (?:language model|large language model|llm)|i(?:'m| am) an? (?:ai|assistant|chatbot) (?:created|developed|made|built|trained) by)/i.test(answer)
    ? safeFallback.trim()
    : answer;
}