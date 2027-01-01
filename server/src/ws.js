const { WebSocketServer: WSS, WebSocket } = require('ws');
const {
  RoomParticipant, Message, Exam, ExamSession, Student, Admin, Notification
} = require('./models');
const communication = require('./services/communication');
const chatModeration = require('./services/chatModeration');
const { archiveExamToBankSafe } = require('./services/examArchive');
const { can, PERMISSIONS } = require('./auth/permissions');
const { canonicalEventType, normalizeProctorEvent } = require('./services/proctor');
const {
  isFocusLossEvent, recordFocusLossAtomic, shouldAutoSubmit, autoSubmitSession, touchHeartbeat
} = require('./services/examLockdown');

const clients = {};

const examTimers = {};

function registerClient(schoolId, userType, userId, ws) {
  if (!clients[schoolId]) clients[schoolId] = {};
  if (!clients[schoolId][userType]) clients[schoolId][userType] = {};
  clients[schoolId][userType][userId] = ws;
}

function unregisterClient(schoolId, userType, userId) {
  if (clients[schoolId] && clients[schoolId][userType]) {
    delete clients[schoolId][userType][userId];
  }
}

function getClient(schoolId, userType, userId) {
  if (clients[schoolId] && clients[schoolId][userType]) {
    return clients[schoolId][userType][userId] || null;
  }
  return null;
}

function sendTo(schoolId, userType, userId, msg) {
  const ws = getClient(schoolId, userType, userId);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastToSchool(schoolId, msg, skipWs) {
  if (!clients[schoolId]) return;
  for (const type of Object.keys(clients[schoolId])) {
    for (const id of Object.keys(clients[schoolId][type])) {
      if (skipWs && skipWs === clients[schoolId][type][id]) continue;
      const ws = clients[schoolId][type][id];
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    }
  }
}

async function broadcastToRoom(schoolId, roomId, msg, skipWs) {
  const participants = await RoomParticipant.find({ roomId });
  for (const p of participants) {
    if (skipWs && getClient(schoolId, p.userType, p.userIdentifier) === skipWs) continue;
    sendTo(schoolId, p.userType, p.userIdentifier, msg);
  }
}

function notifyAdmins(schoolId, msg, targetAdmin, excludeAdminId) {
  if (!clients[schoolId] || !clients[schoolId].admin) return;
  const excluded = excludeAdminId ? String(excludeAdminId) : '';
  if (targetAdmin) {
    if (excluded && String(targetAdmin) === excluded) return;
    sendTo(schoolId, 'admin', targetAdmin, msg);
    return;
  }
  for (const id of Object.keys(clients[schoolId].admin)) {
    if (excluded && String(id) === excluded) continue;
    const ws = clients[schoolId].admin[id];
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

// A single parent, so one parent's activity is not announced to the school.
function notifyParent(schoolId, msg, targetParent) {
  if (!targetParent) return;
  sendTo(schoolId, 'parent', targetParent, msg);
}

function notifyStudents(schoolId, msg, targetStudent) {
  if (!clients[schoolId] || !clients[schoolId].student) return;
  if (targetStudent) {
    sendTo(schoolId, 'student', targetStudent, msg);
    return;
  }
  for (const id of Object.keys(clients[schoolId].student)) {
    const ws = clients[schoolId].student[id];
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

function notifyParents(schoolId, msg, targetParent) {
  if (!clients[schoolId] || !clients[schoolId].parent) return;
  if (targetParent) {
    sendTo(schoolId, 'parent', targetParent, msg);
    return;
  }
  for (const id of Object.keys(clients[schoolId].parent)) {
    const ws = clients[schoolId].parent[id];
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

// Address staff by the job they do, not by a hard-coded list of ids.
//
// notifyAdmins() with no target fanned a message out to every teacher in the
// school, which is how a student's sick card ended up in the chat monitor of a
// teacher who has no relationship to that student. Sockets are keyed by admin id
// and the role lives on the Admin document, so the ids are resolved here first.
// Also writes a Notification row per recipient, otherwise a request raised while
// the approver had no tab open vanished silently.
async function notifyAdminRoles(schoolId, roles, msg, notification) {
  const wanted = [...new Set((roles || []).filter(Boolean))];
  if (!wanted.length) return [];
  let admins = [];
  try {
    admins = await Admin.find({ schoolId, role: { $in: wanted } }).select('_id fullName role');
  } catch (err) {
    console.error('notifyAdminRoles lookup failed:', err.message);
    return [];
  }
  for (const a of admins) {
    const id = String(a._id);
    sendTo(schoolId, 'admin', id, msg);
    if (notification) {
      try {
        await Notification.create({
          schoolId,
          type: 'system',
          recipientType: 'admin',
          recipientId: id,
          title: notification.title || '',
          content: notification.content,
          link: notification.link || ''
        });
      } catch (err) {
        console.error('notifyAdminRoles notification failed:', err.message);
      }
    }
  }
  return admins.map(a => String(a._id));
}

// Plain async function rather than `new Promise(async ... )`: an async executor
// drops rejections on the floor instead of rejecting the promise.
async function findIdentity(schoolId, userType, userId) {
  try {
    if (userType === 'student') {
      const s = await Student.findOne({ schoolId, studentId: userId });
      return s ? { name: `${s.firstName} ${s.lastName}`, avatar: s.profileImage || '', user: s } : null;
    }
    const a = await Admin.findById(userId);
    return a ? { name: a.fullName, avatar: '', user: a } : null;
  } catch  {
    return null;
  }
}

// A reply quote is presentation only: keep the id (to jump to the original) and
// a short who/what excerpt, and drop everything else a client might send.
function sanitizeReplyTo(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const ground = (v, n) => String(v == null ? '' : v).slice(0, n);
  const msgId = ground(replyTo.msgId, 40);
  if (!/^[a-f0-9]{24}$/i.test(msgId)) return null;
  return { msgId, senderName: ground(replyTo.senderName, 80), preview: ground(replyTo.preview, 140) };
}

async function handleChatMessage(schoolId, userType, userId, data, ws) {
  const { roomId, mediaUrl, fileName, messageType, durationSeconds } = data;
  const content = String(data.content == null ? '' : data.content).split('\u0000').join('').trim().slice(0, 4000);
  const replyTo = sanitizeReplyTo(data.replyTo);

  // Every early exit used to be a bare `return`, so a message the server declined
  // produced no frame at all. The client had already cleared its input box and was
  // waiting on an echo that never came, so the text simply vanished with no error
  // and no way to tell a dropped send from a slow one. The client retries these
  // over REST, which has its own validation and error reporting.
  const reject = (reason) => {
    try {
      ws.send(JSON.stringify({ type: 'chat_message_rejected', roomId, reason }));
    } catch  { /* socket already gone */ }
  };

  if (!roomId) return;

  // The room is the tenant boundary. A crafted room id from another school must
  // never resolve through a participant row that happens to share an id.
  const room = await require('./models').Room.findOne({ _id: roomId, schoolId }).select('_id type').lean();
  if (!room) return reject('Conversation not found.');

  const participant = await RoomParticipant.findOne({ roomId, userType, userIdentifier: userId });
  if (!participant) return reject('You are not a participant in this conversation.');

  if (userType === 'student') {
    const restriction = await chatModeration.activeRestriction(schoolId, userId);
    if (restriction) {
      ws.send(JSON.stringify({
        type: 'chat_message_rejected',
        roomId,
        reason: 'Your messaging is temporarily restricted. You can read conversations but cannot send new messages.',
        restricted: true,
        restriction: chatModeration.restrictionForStudent(restriction)
      }));
      return;
    }
  }

  if ((!content && !mediaUrl) || String(data.content || '').length > 4000) {
    return reject(!content && !mediaUrl
      ? 'Write a message or attach a file.'
      : 'Messages are limited to 4,000 characters.');
  }

  // Being in a room is not enough of a check: an older room could still hold a
  // pair the matrix no longer allows, so the pair is re-checked on every message.
  const others = await RoomParticipant.find({
    roomId,
    $or: [{ userType: { $ne: userType } }, { userIdentifier: { $ne: userId } }]
  });
  for (const other of others) {
    const verdict = await communication.canMessagePair(schoolId, { userType, userIdentifier: userId }, {
      userType: other.userType, userIdentifier: other.userIdentifier
    });
    if (!verdict.ok) {
      ws.send(JSON.stringify({ type: 'error', message: verdict.reason, roomId }));
      return;
    }
  }

  // A client must not be able to hand the server an arbitrary URL as "media".
  if (mediaUrl && !/^\/uploads\/(chat|family|voice)\//.test(mediaUrl)) {
    ws.send(JSON.stringify({ type: 'error', message: 'Attachment was not uploaded.', roomId }));
    return;
  }

  const identity = await findIdentity(schoolId, userType, userId);
  if (!identity) return reject('Your account could not be found for this conversation.');

  const type = ['text', 'file', 'image', 'voice'].includes(messageType) ? messageType : (mediaUrl ? 'file' : 'text');
  const message = await Message.create({
    roomId,
    senderType: userType,
    senderIdentifier: userId,
    content: content || '',
    mediaUrl: mediaUrl || '',
    fileName: fileName || '',
    messageType: type,
    durationSeconds: type === 'voice' ? Math.max(0, Math.min(600, parseInt(durationSeconds || 0, 10) || 0)) : 0,
    ...(replyTo ? { replyTo } : {})
  });

  const msgObj = {
    _id: message._id,
    roomId,
    senderType: userType,
    senderIdentifier: userId,
    content: message.content,
    mediaUrl: message.mediaUrl,
    fileName: message.fileName,
    messageType: message.messageType,
    durationSeconds: message.durationSeconds,
    replyTo: message.replyTo && message.replyTo.msgId ? message.replyTo : undefined,
    isFlagged: false,
    senderName: identity.name,
    senderAvatar: identity.avatar,
    createdAt: message.createdAt
  };

  // `roomId` must sit at the top level of the frame: every client filters on
  // `data.roomId === activeRoom._id`, not `data.message.roomId`. Without it the
  // frame arrived and was thrown away, leaving the 3s poll as the only thing
  // that ever painted a new message.
  //
  // The sender is also echoed explicitly. broadcastToRoom is called with the
  // sender's socket as skipWs, so the sender was excluded from its own
  // broadcast, and the clients have no optimistic insert to cover that gap --
  // which is why a sent message stayed invisible until the page was refreshed.
  // Both clients de-duplicate on `_id`, so the echo cannot double up.
  const frame = { type: 'new_message', roomId, message: msgObj };
  sendTo(schoolId, userType, userId, frame);
  await broadcastToRoom(schoolId, roomId, frame, ws);

  // Safety evaluation is advisory and scoped: it returns immediately unless
  // this is a direct conversation between two active students in this school.
  if (userType === 'student' && content) {
    chatModeration.evaluateStudentMessage({
      schoolId,
      roomId,
      message,
      senderName: identity.name
    }).catch((err) => console.error('chat moderation error', err.message));
  }
}

function handleExamEvent(schoolId, userType, userId, data) {
  if (userType !== 'student') return;
  const { sessionId, event } = data;
  // The accepted vocabulary is owned by services/proctor.js so the page, the
  // extension and the invigilator flag all write the same names. Legacy names
  // (`blur`, `app_switch`, `copy_paste`) are canonicalised rather than dropped.
  if (!canonicalEventType(event)) return;
  if (!sessionId) return;

  // The studentId filter is load-bearing, not defensive tidiness. This handler
  // increments a proctoring counter, and it used to look the session up by id
  // alone, so any student socket could name a classmate's session and inflate
  // their record. Two students could also collide on one session and double-count
  // each other's events. Ownership is therefore part of matching the document,
  // not a check performed afterwards. The record itself is report-only, but a
  // strict sitting may be ended once the focus-loss threshold is crossed; that
  // decision is taken by services/examLockdown, not by the counter here.
  ExamSession.findOne({ _id: sessionId, studentId: userId }).then(async (session) => {
    if (!session || session.status !== 'in_progress') return;
    // The page stamps its first post-gate event with secureMode, so enforcement
    // starts even if the dedicated ready call was lost.
    if (data.secureMode === true && !session.secureModeAt) session.secureModeAt = new Date();
    session.cheatFlags = (session.cheatFlags || 0) + 1;
    const ev = normalizeProctorEvent(
      { ...data, type: event },
      { source: data.source === 'shell' ? 'shell' : 'page', total: session.cheatFlags }
    );
    if (!ev) {
      session.cheatFlags -= 1;
      return;
    }
    session.cheatEvents.push(ev);
    const focusEvent = isFocusLossEvent(ev.type);
    touchHeartbeat(session);
    await session.save();

    // Include the student's live score so the examiner sees it instantly alongside the alert.
    let score = null;
    try {
      const { computeLiveProgress } = require('./services/examLive');
      const prog = await computeLiveProgress(session._id);
      if (prog) score = prog.score;
    } catch  {}

    notifyAdmins(schoolId, {
      type: 'cheat_alert',
      examId: String(session.examId),
      sessionId,
      studentId: userId,
      event,
      durationMs: ev.durationMs,
      url: ev.url,
      title: ev.title,
      keyCombo: ev.keyCombo,
      flags: session.cheatFlags,
      score,
      at: ev.at
    });

    if (focusEvent) {
      const focusSession = await recordFocusLossAtomic(session._id);
      if (focusSession && shouldAutoSubmit(focusSession)) {
        await autoSubmitSession(focusSession, 'lockdown_focus_loss_limit');
      }
    }
  }).catch(() => {});
}

function handleAdminExamControl(schoolId, userType, userId, data, ws) {
  if (userType !== 'admin') return;
  // Running an exam is the academic coordinator's or the director's call. Being
  // a staff account is not enough: the registrar has no teaching duty, and a
  // registrar socket should not be able to end a live exam.
  if (!ws || !ws.role) return;
  if (ws.higherExamCreator === true) {
    // allowed
  } else if (!can(ws.role, PERMISSIONS.EXAMS_MANAGE)) return;
  const { examId, action, extraMinutes } = data;
  if (!examId) return;
  if (!['start', 'stop', 'extend'].includes(action)) return;

  // Every write is scoped by schoolId as part of the filter, not checked after
  // the fact. These updates used to match on examId alone, so a staff socket
  // belonging to one school could start, stop or extend an exam belonging to
  // another school by guessing its id -- and 'stop' would additionally submit
  // every in-progress session under it.
  const examFilter = { _id: examId, schoolId };
  const sessionFilter = { examId, schoolId };

  if (action === 'start') {
    Exam.findOneAndUpdate(examFilter, { status: 'active', startedAt: new Date() }).then(async (exam) => {
      // A miss here means the exam is not this school's to control; say nothing
      // rather than broadcasting a start for an exam nobody in this school can see.
      if (!exam) return;
      broadcastToSchool(schoolId, { type: 'exam_started', examId });
    }).catch(err => console.error('[ws] exam start failed:', err.message));
  } else if (action === 'stop') {
    Exam.findOneAndUpdate(examFilter, { status: 'closed' }).then(async (exam) => {
      if (!exam) return;
      // Grade every in-progress session, exactly like the timer path does. A bare
      // status flip left sessions with no score and no ExamAnswer rows, so the
      // students got nothing and item analytics counted phantom submissions.
      const activeSessions = await ExamSession.find({ ...sessionFilter, status: 'in_progress' });
      const { gradeExam } = require('./services/examGrading');
      for (const s of activeSessions) {
        await gradeExam(s, exam, false);
      }
      broadcastToSchool(schoolId, { type: 'exam_ended', examId, reason: 'Admin stopped the exam' });
      if (examTimers[examId]) { clearInterval(examTimers[examId]); delete examTimers[examId]; }
      // File the paper into the question bank now it is over. Re-read by id
      // because findOneAndUpdate returned the pre-close document.
      await archiveExamToBankSafe(examId);
    }).catch(err => console.error('[ws] exam stop failed:', err.message));
  } else if (action === 'extend') {
    // Clamped: the value arrives from a socket and $inc would otherwise accept
    // an arbitrary number and push a session's end time years into the future.
    const minutes = Math.max(1, Math.min(120, Number(extraMinutes) || 5));
    ExamSession.updateMany({ ...sessionFilter, status: 'in_progress' }, { $inc: { endTime: minutes * 60000 } }).then(() => {
      broadcastToSchool(schoolId, { type: 'exam_extended', examId, extraMinutes: minutes });
    }).catch(err => console.error('[ws] exam extend failed:', err.message));
  }
}

async function handleAdminBroadcast(schoolId, userType, data, ws) {
  if (userType !== 'admin') return;
  // Broadcasting reaches every student in the school at once, so it is a
  // capability rather than a side effect of being staff.
  if (!ws || !can(ws.role, PERMISSIONS.NOTIFICATIONS_SEND)) return;
  const { content, targetStudent } = data;
  if (!content || !String(content).trim()) return;
  const notif = await Notification.create({
    schoolId,
    type: 'ad',
    targetStudent: targetStudent || null,
    content: String(content)
  });
  notifyStudents(schoolId, { type: 'notification', notification: notif }, targetStudent);
}

// ---- WebRTC signaling (relay only; media is peer-to-peer) ----

function relayCall(schoolId, to, msg) {
  const { userType, userId, directUserId } = to || {};
  if (directUserId) {
    sendTo(schoolId, to.directUserType, directUserId, msg);
    return;
  }
  sendTo(schoolId, userType, userId, msg);
}

function handleCallSignal(schoolId, userType, userId, data, ws) {
  const { callId, to } = data;
  if (!callId || !to) return;

  // Validate the relay target. The type must be one of the three real portals
  // and the identifier non-empty; anything else is dropped. relayCall still
  // scopes delivery to this school and only reaches a socket that actually
  // authenticated as that user, so a forged target reaches nobody.
  const targetType = to.directUserType ? String(to.directUserType) : String(to.userType || '');
  const targetId = to.directUserId ? String(to.directUserId) : String(to.userId || '');
  if (!['admin', 'parent', 'student'].includes(targetType) || !targetId) return;
  // No self-signalling loops.
  if (targetId === String(userId)) return;

  // The caller's name is the account's real name, never the client's claim:
  // callerName used to be relayed straight from the frame, so anyone could ring
  // a classmate or a staff member while displaying a teacher's name.
  const callerName = ws.displayName || userId;

  if (data.type === 'call_offer') {
    relayCall(schoolId, to, {
      type: 'call_offer', callId, caller: userId, callerType: userType,
      callerName, offer: data.offer
    });
  } else if (data.type === 'call_answer') {
    relayCall(schoolId, to, { type: 'call_answer', callId, answer: data.answer, from: userId });
  } else if (data.type === 'call_ice') {
    relayCall(schoolId, to, { type: 'call_ice', callId, candidate: data.candidate, from: userId });
  } else if (data.type === 'call_end') {
    relayCall(schoolId, to, { type: 'call_end', callId, from: userId });
  } else if (data.type === 'call_decline') {
    relayCall(schoolId, to, { type: 'call_decline', callId, from: userId });
  }
}

function startExamTimer(schoolId, examId, endTime) {
  const interval = setInterval(async () => {
    const now = Date.now();
    const remaining = Math.max(0, Math.floor((endTime - now) / 1000));
    try {
      const sessions = await ExamSession.find({ examId, status: 'in_progress' });
      for (const s of sessions) {
        sendTo(schoolId, 'student', s.studentId, { type: 'exam_timer_sync', sessionId: s._id, remainingSeconds: remaining });
      }
      if (remaining <= 0) {
        clearInterval(interval);
        delete examTimers[examId];
        const exam = await Exam.findById(examId);
        const activeSessions = await ExamSession.find({ examId, status: 'in_progress' });
        const { gradeExam } = require('./services/examGrading');
        for (const s of activeSessions) {
          await gradeExam(s, exam, true);
        }
        await Exam.updateOne({ _id: examId }, { status: 'closed' });
        await archiveExamToBankSafe(examId);
        broadcastToSchool(schoolId, { type: 'exam_ended', examId, reason: 'Time expired' });
      }
    } catch (err) {
      console.error('timer error', err.message);
    }
  }, 10000);
  examTimers[examId] = interval;
}

function WebSocketServer(server) {
  const wss = new WSS({ server });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token') || url.searchParams.get('session_id');

    // Resolves to this socket's identity, or null if it is not allowed to connect.
    //
    // This is deliberately a promise the message handler awaits rather than
    // something that attaches `ws.on('message')` as a side effect. The old code
    // attached the listener only after awaiting the presence writes above, so any
    // frame the client sent between its own `open` event and the end of those
    // writes had no listener at all and was discarded by the EventEmitter -- a
    // message could vanish with no error. Attaching synchronously and queueing on
    // this promise closes that window while still refusing unauthorised sockets.
    const bind = async () => {
      try {
        const { verifyToken } = require('./middleware/auth');
        let payload = null;
        if (token) payload = verifyToken(token) || null;

        if (!payload) {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close();
          return null;
        }

        const schoolId = payload.school_id;
        // Identity is derived only from the verified token. `portal` in the query
        // string is never trusted: a student could otherwise connect with
        // ?portal=admin and be registered in the admin namespace, receiving
        // admin-only frames (moderation reports and their secure-link tokens).
        const userType = payload.portal;
        if (userType !== 'admin' && userType !== 'parent' && userType !== 'student') {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close();
          return null;
        }
        const userId = userType === 'admin' ? payload.admin_id
          : userType === 'parent' ? payload.username : payload.student_id;

        // Role is resolved from the live account, not the token claim, so the
        // privileged message handlers below (start/stop exam, broadcast) cannot be
        // driven by a demoted, deleted or switched-off staff member's old token.
        // Message handlers are an API surface: they sit outside the Express
        // middleware chain, so the checks do not happen by themselves.
        let liveRole = '';
        let higherExamCreator = false;
        // Display name for the call signaling handlers below. Resolved from the
        // account, never from a client-supplied frame, so a caller cannot ring
        // someone while showing another user's name.
        let displayName = '';

        if (userType === 'admin') {
          const admin = await Admin.findOne({ _id: userId, schoolId })
            .select('role isActive higherExamCreator fullName').lean();
          if (!admin || admin.isActive === false) {
            ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
            ws.close();
            return null;
          }
          liveRole = admin.role || '';
          higherExamCreator = admin.higherExamCreator === true;
          displayName = admin.fullName || payload.full_name || '';
          await Admin.updateOne({ _id: userId }, { isOnline: true, lastSeen: new Date() });
        } else if (userType === 'parent') {
          const parent = await require('./models').Parent.findOne({ schoolId, username: userId }).select('fullName').lean();
          if (!parent) {
            ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
            ws.close();
            return null;
          }
          displayName = parent.fullName || '';
          await require('./models').Parent.updateOne({ schoolId, username: userId }, { isOnline: true, lastSeen: new Date() });
        } else {
          const student = await Student.findOne({ schoolId, studentId: userId }).select('firstName lastName').lean();
          if (!student) {
            ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
            ws.close();
            return null;
          }
          displayName = `${student.firstName} ${student.lastName}`.trim();
          await Student.updateOne({ schoolId, studentId: userId }, { isOnline: true, lastSeen: new Date() });
        }

        registerClient(schoolId, userType, userId, ws);
        ws.userType = userType;
        ws.userId = userId;
        ws.schoolId = schoolId;
        ws.role = liveRole;
        ws.higherExamCreator = higherExamCreator;
        ws.displayName = displayName;

        ws.send(JSON.stringify({ type: 'connected', message: 'Connected to EduOS realtime hub' }));

        broadcastUserStatus(schoolId, userType, userId, true);

        return { schoolId, userType, userId };
      } catch  {
        try { ws.send(JSON.stringify({ type: 'error', message: 'Invalid session' })); } catch  { /* already closing */ }
        ws.close();
        return null;
      }
    };

    const identity = bind();

    ws.on('message', (data) => {
      identity.then((id) => {
        if (id) handleClientMessage(id.schoolId, id.userType, id.userId, data, ws);
      });
    });

    ws.on('close', () => {
      identity.then((id) => {
        if (!id) return;
        const { schoolId, userType, userId } = id;
        unregisterClient(schoolId, userType, userId);
        if (userType === 'admin') {
          Admin.updateOne({ _id: userId }, { isOnline: false, lastSeen: new Date() }).catch(() => {});
        } else if (userType === 'parent') {
          require('./models').Parent.updateOne({ schoolId, username: userId }, { isOnline: false, lastSeen: new Date() }).catch(() => {});
        } else {
          Student.updateOne({ schoolId, studentId: userId }, { isOnline: false, lastSeen: new Date() }).catch(() => {});
        }
        broadcastUserStatus(schoolId, userType, userId, false);
      });
    });
  });

  // heartbeat
  const heartbeat = setInterval(() => {
    wss.clients.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    });
  }, 30000);

  // unref so the timer alone cannot hold the process open, and clear it on close
  // so a server restart (or a test harness) does not leak the interval.
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  const closeAll = wss.close.bind(wss);
  wss.close = (cb) => {
    clearInterval(heartbeat);
    return closeAll(cb);
  };

  return wss;
}

// Presence is advisory: it is fired without await from the connect and close paths
// and a failure here (including the database going away during shutdown) must not
// surface as an unhandled rejection.
async function broadcastUserStatus(schoolId, userType, userId, isOnline) {
  try {
    const participantRooms = await RoomParticipant.find({ userType, userIdentifier: userId }).select('roomId');
    for (const p of participantRooms) {
      await broadcastToRoom(schoolId, p.roomId, {
        type: 'user_status',
        userId,
        userType,
        isOnline,
        lastSeen: new Date()
      });
    }
  } catch (err) {
    // "client has been closed" is the normal teardown path, not a fault.
    if (!/closed/i.test(err.message)) console.error('broadcastUserStatus failed:', err.message);
  }
}

function handleClientMessage(schoolId, userType, userId, data, ws) {
  let parsed;
  try { parsed = JSON.parse(data); } catch  { return; }
  const { type } = parsed;

  if (type === 'chat_message') {
    handleChatMessage(schoolId, userType, userId, parsed, ws).catch(err => console.error(err.message));
  } else if (type === 'typing') {
    if (parsed.roomId) {
      broadcastToRoom(schoolId, parsed.roomId, {
        type: 'typing',
        roomId: parsed.roomId,
        userId,
        userType
      }, ws);
    }
  } else if (type === 'exam_event') {
    handleExamEvent(schoolId, userType, userId, parsed);
  } else if (type === 'admin_exam_control') {
    handleAdminExamControl(schoolId, userType, userId, parsed, ws);
  } else if (type === 'admin_broadcast') {
    handleAdminBroadcast(schoolId, userType, parsed, ws).catch(err => console.error(err.message));
  } else if (type === 'call_offer' || type === 'call_answer' || type === 'call_ice' || type === 'call_end' || type === 'call_decline') {
    handleCallSignal(schoolId, userType, userId, parsed, ws);
  } else if (type === 'ping') {
    ws.send(JSON.stringify({ type: 'pong' }));
  }
}

module.exports = {
  WebSocketServer,
  sendTo,
  broadcastToSchool,
  broadcastToRoom,
  notifyAdmins,
  notifyAdminRoles,
  notifyStudents,
  notifyParents,
  notifyParent,
  startExamTimer,
  getClient,
  getOnlineUsers
};

// List of currently-connected user ids per type for a school (used by the
// discussion calling UI).
function getOnlineUsers(schoolId) {
  const out = { students: [], admins: [], parents: [] };
  if (clients[schoolId]) {
    if (clients[schoolId].student) {
      out.students = Object.keys(clients[schoolId].student);
    }
    if (clients[schoolId].admin) {
      out.admins = Object.keys(clients[schoolId].admin);
    }
    if (clients[schoolId].parent) {
      out.parents = Object.keys(clients[schoolId].parent);
    }
  }
  return out;
}

