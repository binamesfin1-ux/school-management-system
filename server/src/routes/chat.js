const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const {
  Room, RoomParticipant, Message, Student, Admin, Parent, Notification, Report,
  ModerationCase
} = require('../models');
const { requireStudent, requireStudentActive, getToken, verifyToken } = require('../middleware/auth');
const communication = require('../services/communication');
const chatModeration = require('../services/chatModeration');
const { broadcastToRoom, notifyAdmins, notifyStudents, notifyParent } = require('../ws');

const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx', '.txt', '.zip', '.mp3', '.mp4', '.aac', '.ppt', '.pptx',
  // Voice notes recorded in the browser.
  '.webm', '.ogg', '.oga', '.opus', '.wav', '.m4a', '.3gp'];
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_VOICE_SIZE = 8 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 4000;
const UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'chat');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const rand = crypto.randomBytes(16).toString('hex');
    cb(null, `${Date.now()}_${rand}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      return cb(new Error('File type not allowed'));
    }
    cb(null, true);
  }
});

// Voice notes get a much smaller cap than attachments.
const voiceUpload = multer({
  storage,
  limits: { fileSize: MAX_VOICE_SIZE },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!['.webm', '.ogg', '.oga', '.opus', '.wav', '.m4a', '.mp3', '.aac', '.3gp'].includes(ext)) {
      return cb(new Error('File type not allowed'));
    }
    cb(null, true);
  }
});

function magicBytesMatch(buffer, ext) {
  const sigs = {
    '.jpg': [0xFF, 0xD8, 0xFF], '.jpeg': [0xFF, 0xD8, 0xFF],
    '.png': [0x89, 0x50, 0x4E, 0x47],
    '.gif': [0x47, 0x49, 0x46], '.webp': [0x52, 0x49, 0x46, 0x46],
    // Audio containers: a renamed executable must not pass as a voice note.
    '.wav': [0x52, 0x49, 0x46, 0x46], '.ogg': [0x4F, 0x67, 0x67, 0x53],
    '.mp3': [0x49, 0x44, 0x33], '.m4a': [0x66, 0x74, 0x79, 0x70]
  };
  const sig = sigs[ext];
  if (!sig) return true;
  for (let i = 0; i < sig.length; i++) {
    if (buffer[i] !== sig[i]) return false;
  }
  return true;
}

// Who the caller is, in the shape the matrix and the rooms both use.
function currentUser(req) {
  return communication.actorFromSession(req.session);
}

const requireAnyUser = (req, res, next) => {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload || (payload.portal !== 'student' && payload.portal !== 'admin' && payload.portal !== 'parent')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.session = payload;
  next();
};

// A suspended student loses chat access; staff and parents are unaffected.
const requireChatAllowed = (req, res, next) => {
  if (req.session.portal === 'student') return requireStudentActive(req, res, next);
  next();
};

// RoomParticipant and Message carry no schoolId of their own: the Room is the
// tenant boundary. Every roomId taken from the client must be resolved through
// Room first, or a crafted id would reach another school's conversation.
async function roomInSchool(roomId, schoolId) {
  if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) return null;
  return Room.findOne({ _id: roomId, schoolId });
}

function cleanMessageContent(value) {
  const text = String(value == null ? '' : value).split('\u0000').join('').trim();
  return text.slice(0, MAX_MESSAGE_LENGTH);
}

async function chatRestrictionFor(req) {
  if (req.session?.portal !== 'student') return null;
  return chatModeration.activeRestriction(req.session.school_id, req.session.student_id);
}

function restrictedResponse(res, restriction) {
  return res.status(403).json({
    error: 'Your messaging is temporarily restricted. You can read conversations but cannot send new messages.',
    restricted: true,
    restriction: chatModeration.restrictionForStudent(restriction)
  });
}

// POST /api/chat/file — secure chat file upload (§15 fix): safe whitelist, 20MB cap,
// magic-byte MIME verification for images, random server-side filename.
router.post('/file', requireAnyUser, requireChatAllowed, upload.single('file'), async (req, res) => {
  try {
    const restriction = await chatRestrictionFor(req);
    if (restriction) {
      if (req.file?.path) fs.unlink(req.file.path, () => {});
      return restrictedResponse(res, restriction);
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    const head = fs.readFileSync(req.file.path);
    if (!magicBytesMatch(head, ext)) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'File content does not match its extension' });
    }
    const mediaUrl = `/uploads/chat/${req.file.filename}`;
    res.json({ status: 'ok', mediaUrl, fileName: req.file.originalname, messageType: isImageExt(ext) ? 'image' : 'file' });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Upload failed' });
  }
});

// POST /api/chat/voice — record a voice note in the browser and send it as a
// message. Families in particular asked for voice rather than typing.
router.post('/voice', requireAnyUser, requireChatAllowed, voiceUpload.single('audio'), async (req, res) => {
  try {
    const restriction = await chatRestrictionFor(req);
    if (restriction) {
      if (req.file?.path) fs.unlink(req.file.path, () => {});
      return restrictedResponse(res, restriction);
    }
    if (!req.file) return res.status(400).json({ error: 'No audio recorded' });
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    const head = fs.readFileSync(req.file.path);
    if (!magicBytesMatch(head, ext)) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'That file is not valid audio' });
    }
    const durationSeconds = Math.max(0, Math.min(600, parseInt(req.body.durationSeconds || 0, 10) || 0));
    res.json({
      status: 'ok',
      mediaUrl: `/uploads/chat/${req.file.filename}`,
      fileName: req.file.originalname,
      messageType: 'voice',
      durationSeconds
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Voice upload failed' });
  }
});

function isImageExt(ext) {
  return ['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext);
}

// A reply quote is presentation only, so it is trimmed hard and only the three
// expected keys survive. Never trust a client to send a whole message object.
function sanitizeReplyTo(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return undefined;
  const ground = (v, n) => String(v == null ? '' : v).slice(0, n);
  const msgId = ground(replyTo.msgId, 40);
  if (!/^[a-f0-9]{24}$/i.test(msgId)) return undefined;
  return { msgId, senderName: ground(replyTo.senderName, 80), preview: ground(replyTo.preview, 140) };
}

router.use((err, req, res, _next) => {
  if (err && err.message === 'File type not allowed') {
    return res.status(400).json({ error: 'File type not allowed' });
  }
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File too large. Max 20MB (8MB for voice).' });
  }
  res.status(500).json({ error: 'Upload error' });
});

async function populateMessage(m) {
  const plain = m.toObject ? m.toObject() : m;
  let senderName = '';
  let senderAvatar = '';
  if (plain.senderType === 'student') {
    const s = await Student.findOne({ studentId: plain.senderIdentifier });
    if (s) { senderName = `${s.firstName} ${s.lastName}`; senderAvatar = s.profileImage || ''; }
  } else if (plain.senderType === 'parent') {
    const p = await Parent.findOne({ username: plain.senderIdentifier });
    if (p) { senderName = p.fullName; senderAvatar = p.profileImage || ''; }
  } else if (plain.senderType === 'admin') {
    const a = await Admin.findById(plain.senderIdentifier);
    if (a) senderName = a.fullName;
  } else {
    senderName = 'System';
  }
  return { ...plain, senderName, senderAvatar };
}

async function describeParticipant(op) {
  if (op.userType === 'student') {
    const s = await Student.findOne({ studentId: op.userIdentifier });
    if (s) return { name: `${s.firstName} ${s.lastName}`, avatar: s.profileImage || '', id: s.studentId, userType: 'student', role: 'student', online: !!s.isOnline };
    return null;
  }
  if (op.userType === 'parent') {
    const p = await Parent.findOne({ username: op.userIdentifier });
    if (p) return { name: p.fullName, avatar: p.profileImage || '', id: p.username, userType: 'parent', role: 'parent', online: !!p.isOnline };
    return null;
  }
  const a = await Admin.findById(op.userIdentifier);
  if (a) {
    const roleLabel = a.role === 'admin' ? 'School Admin' : a.role === 'registrar' ? 'Registrar' : a.role === 'homeroom_teacher' ? 'Home-room Teacher' : 'Teacher';
    return { name: a.fullName, avatar: '', id: String(a._id), userType: 'admin', role: a.role, roleLabel, online: !!a.isOnline };
  }
  return null;
}

router.get('/rooms', requireAnyUser, requireChatAllowed, async (req, res) => {
  try {
    const user = currentUser(req);
    const parts = await RoomParticipant.find({ userType: user.userType, userIdentifier: user.id });
    const roomIds = parts.map(p => p.roomId);
    const rooms = await Room.find({ _id: { $in: roomIds }, schoolId: req.session.school_id });

    const result = [];
    for (const room of rooms) {
      const otherParts = await RoomParticipant.find({
        roomId: room._id,
        $or: [{ userType: { $ne: user.userType } }, { userIdentifier: { $ne: user.id } }]
      });
      let other = null;
      let otherOnline = false;
      if (room.type === 'direct' && otherParts.length > 0) {
        other = await describeParticipant(otherParts[0]);
        otherOnline = !!(other && other.online);
      }
      const lastMsg = await Message.findOne({ roomId: room._id, isDeleted: { $ne: true } }).sort({ createdAt: -1 });
      const unread = await Message.countDocuments({
        roomId: room._id,
        isRead: { $ne: true },
        $or: [{ senderType: { $ne: user.userType } }, { senderIdentifier: { $ne: user.id } }]
      });
      result.push({
        _id: room._id, type: room.type, name: room.name, avatar: room.avatar, description: room.description, isPublic: room.isPublic,
        other, otherOnline, unread,
        preview: lastMsg ? (lastMsg.messageType === 'voice' ? '🎤 Voice message' : lastMsg.content) : '',
        previewAt: lastMsg ? lastMsg.createdAt : null
      });
    }
    result.sort((a, b) => (b.previewAt || 0) - (a.previewAt || 0));
    const restriction = await chatRestrictionFor(req);
    res.json({
      rooms: result,
      policy: communication.policyFor(user.column),
      restriction: chatModeration.restrictionForStudent(restriction)
    });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/messages', requireAnyUser, requireChatAllowed, async (req, res) => {
  const { roomId } = req.query;
  try {
    const user = currentUser(req);
    const room = await roomInSchool(roomId, req.session.school_id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const part = await RoomParticipant.findOne({ roomId, userType: user.userType, userIdentifier: user.id });
    if (!part) return res.status(403).json({ error: 'Not a participant' });
    const messages = await Message.find({ roomId }).sort({ createdAt: 1 }).limit(200);
    const populated = await Promise.all(messages.map(m => populateMessage(m)));
    // Opening a room is what "reading" means here, so the unread badge clears.
    await Message.updateMany(
      { roomId, isRead: { $ne: true }, $or: [{ senderType: { $ne: user.userType } }, { senderIdentifier: { $ne: user.id } }] },
      { $set: { isRead: true } }
    );
    res.json({ messages: populated });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/poll', requireAnyUser, requireChatAllowed, async (req, res) => {
  const { roomId, sinceId } = req.query;
  try {
    const user = currentUser(req);
    const room = await roomInSchool(roomId, req.session.school_id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const part = await RoomParticipant.findOne({ roomId, userType: user.userType, userIdentifier: user.id });
    if (!part) return res.status(403).json({ error: 'Not a participant' });
    const filter = { roomId };
    if (sinceId) filter._id = { $gt: new mongoose.Types.ObjectId(sinceId) };
    const messages = await Message.find(filter).sort({ createdAt: 1 }).limit(50);
    const populated = await Promise.all(messages.map(m => populateMessage(m)));
    res.json({ messages: populated });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/message', requireAnyUser, requireChatAllowed, async (req, res) => {
  const { roomId, mediaUrl, fileName, messageType, durationSeconds, replyTo } = req.body;
  const content = cleanMessageContent(req.body.content);
  try {
    const user = currentUser(req);
    const room = await roomInSchool(roomId, req.session.school_id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const part = await RoomParticipant.findOne({ roomId, userType: user.userType, userIdentifier: user.id });
    if (!part) return res.status(403).json({ error: 'Not a participant' });

    const restriction = await chatRestrictionFor(req);
    if (restriction) return restrictedResponse(res, restriction);

    if (mediaUrl && !/^\/uploads\/(chat|family|voice)\//.test(String(mediaUrl))) {
      return res.status(400).json({ error: 'Attachment was not uploaded.' });
    }
    if (!content && !mediaUrl) {
      return res.status(400).json({ error: 'Write a message or attach a file.' });
    }
    if (String(req.body.content || '').length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.` });
    }

    const type = ['text', 'file', 'image', 'voice'].includes(messageType) ? messageType : (mediaUrl ? 'file' : 'text');
    const message = await Message.create({
      roomId, senderType: user.userType, senderIdentifier: user.id,
      content, mediaUrl: mediaUrl || '', fileName: fileName || '',
      messageType: type,
      durationSeconds: type === 'voice' ? Math.max(0, Math.min(600, parseInt(durationSeconds || 0, 10) || 0)) : 0,
      replyTo: sanitizeReplyTo(replyTo)
    });
    let isFlagged = false;
    // Safety evaluation is centralised and, crucially, checks the conversation
    // is a direct student-to-student room before looking at any content. A
    // teacher-student or mixed group message is never sent to the moderator.
    if (user.userType === 'student' && content) {
      const evaluation = await chatModeration.evaluateStudentMessage({
        schoolId: req.session.school_id,
        roomId,
        message,
        senderName: `${req.session.first_name || ''} ${req.session.last_name || ''}`.trim()
      }).catch((err) => {
        console.error('[chat.js] moderation evaluation', err.message);
        return { eligible: false, flagged: false };
      });
      isFlagged = !!evaluation.flagged;
      if (isFlagged) message.isFlagged = true;
    }
    const populated = await populateMessage(message);
    // Broadcast to all connected room participants in realtime (HTTP fallback is still
    // realtime when other clients are on WebSocket). `roomId` is top-level because the
    // clients filter new_message frames on data.roomId.
    broadcastToRoom(req.session.school_id, roomId, { type: 'new_message', roomId, message: populated }).catch(() => {});
    // Notify group/channel members about a new upload (media/file), excluding sender.
    if (mediaUrl) {
      try {
        const room = await Room.findById(roomId);
        if (room && (room.type === 'group' || room.type === 'channel')) {
          const parts = await RoomParticipant.find({ roomId, userIdentifier: { $ne: user.id } });
          const senderName = user.userType === 'admin' ? (req.session.full_name || 'Staff') : (req.session.student_id || user.id);
          for (const p of parts) {
            const notif = await Notification.create({
              schoolId: req.session.school_id,
              type: 'media',
              title: 'New upload in ' + room.name,
              content: `${senderName} shared ${fileName ? `"${fileName}"` : 'a file'} in ${room.name}.`,
              recipientType: p.userType === 'admin' ? 'admin' : 'student',
              recipientId: p.userIdentifier,
              filePath: mediaUrl || '',
              fileName: fileName || ''
            });
            if (p.userType === 'admin') notifyAdmins(req.session.school_id, { type: 'notification', notification: notif });
            else notifyStudents(req.session.school_id, { type: 'notification', notification: notif }, p.userIdentifier);
          }
        }
      } catch  { /* non-fatal */ }
    }
    res.json({ status: 'ok', msgId: message._id, mediaUrl: message.mediaUrl, isFlagged, message: populated });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/chat/search — full-text search over message content.
//
// Authorisation comes from participation, not from the query: only rooms the
// caller is a member of are ever considered, and the matrix is re-checked per
// room so a stale room left over from before the policy cannot leak results.
//   ?q=term            search every conversation the caller is in
//   ?q=term&roomId=..  search just that conversation
router.get('/search', requireAnyUser, requireChatAllowed, async (req, res) => {
  const term = String(req.query.q || '').trim();
  const { roomId } = req.query;
  const scope = roomId ? 'room' : 'all';
  if (term.length < 2) return res.json({ results: [], scope, term });

  try {
    const user = currentUser(req);
    const myParts = await RoomParticipant.find({ userType: user.userType, userIdentifier: user.id }).select('roomId');
    let roomIds = myParts.map(p => p.roomId);
    if (roomId) {
      // A room the caller is not a member of is treated as "no results",
      // never as an error that reveals whether the room exists.
      if (!roomIds.some(id => String(id) === String(roomId))) {
        return res.json({ results: [], scope, term });
      }
      roomIds = roomIds.filter(id => String(id) === String(roomId));
    }
    if (roomIds.length === 0) return res.json({ results: [], scope, term });

    const rx = new RegExp(communication.escapeRegex(term), 'i');
    const matches = await Message.find({
      roomId: { $in: roomIds },
      isDeleted: { $ne: true },
      content: rx
    })
      .select('roomId content createdAt senderType senderIdentifier messageType')
      .sort({ createdAt: -1 })
      .limit(60);

    // Re-check the pair for each room once, then reuse the verdict.
    const allowedRooms = new Map();
    for (const id of roomIds) allowedRooms.set(String(id), null);
    for (const id of roomIds) {
      const others = await RoomParticipant.find({
        roomId: id,
        $or: [{ userType: { $ne: user.userType } }, { userIdentifier: { $ne: user.id } }]
      });
      let allowed = true;
      for (const other of others) {
        const verdict = await communication.canMessagePair(req.session.school_id,
          { userType: user.userType, userIdentifier: user.id },
          { userType: other.userType, userIdentifier: other.userIdentifier });
        if (!verdict.ok) { allowed = false; break; }
      }
      allowedRooms.set(String(id), allowed);
    }

    // Label every involved room once: a direct room is stored as "A & B", so
    // the useful label is the other person's name, not the stored string.
    const roomDocs = await Room.find({ _id: { $in: roomIds }, schoolId: req.session.school_id }).select('name type');
    const roomLabels = new Map();
    for (const room of roomDocs) {
      if (room.type !== 'direct') {
        roomLabels.set(String(room._id), room.name || 'Conversation');
        continue;
      }
      const other = await RoomParticipant.findOne({
        roomId: room._id,
        $or: [{ userType: { $ne: user.userType } }, { userIdentifier: { $ne: user.id } }]
      });
      const described = other ? await describeParticipant(other) : null;
      roomLabels.set(String(room._id), described ? described.name : (room.name || 'Conversation'));
    }

    const results = [];
    const senderCache = new Map();
    for (const m of matches) {
      if (allowedRooms.get(String(m.roomId)) === false) continue;
      // Placeholders like "Voice message" or a bare file name are not real
      // text, so they are not offered as something the user "wrote".
      if (m.messageType === 'voice' || m.messageType === 'file') continue;
      const senderKey = `${m.senderType}:${m.senderIdentifier}`;
      if (!senderCache.has(senderKey)) {
        senderCache.set(senderKey, await populateMessage(m));
      }
      const populated = senderCache.get(senderKey);
      results.push({
        _id: m._id,
        roomId: m.roomId,
        roomName: roomLabels.get(String(m.roomId)) || 'Conversation',
        senderName: populated.senderName,
        senderType: m.senderType,
        senderIdentifier: m.senderIdentifier,
        content: m.content,
        snippet: buildSnippet(m.content, term),
        createdAt: m.createdAt
      });
      if (results.length >= 40) break;
    }

    res.json({ results, scope, term });
  } catch (err) {
    console.error('[chat.js] search', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// A short window of text around the first hit, so the user can see why the
// message matched without the client needing to do the maths.
function buildSnippet(content, term) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (text.length <= 140) return text;
  const at = text.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return `${text.slice(0, 140)}…`;
  const start = Math.max(0, at - 50);
  const end = Math.min(text.length, at + term.length + 80);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

// GET /api/chat/contacts — who this account is allowed to message.
// The list is produced from the communication matrix, so a student is never
// offered another student and a parent is never offered another parent.
router.get('/contacts', requireAnyUser, requireChatAllowed, async (req, res) => {
  try {
    const user = currentUser(req);
    const contacts = await communication.listContacts(req.session.school_id, user, req.query.query);
    res.json({ contacts, policy: communication.policyFor(user.column) });
  } catch (err) {
    console.error('[chat.js] contacts', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The student-facing community policy and the categories they can choose when
// reporting a message. Labels come from the same server constants the monitor
// uses, so the two screens cannot drift.
router.get('/community', requireAnyUser, requireChatAllowed, async (req, res) => {
  try {
    const user = currentUser(req);
    const restriction = await chatRestrictionFor(req);
    // The school can hide reasons it does not use from the student report
    // dialog. Threat detection remains active regardless of this list.
    const settings = await chatModeration.settingsFor(req.session.school_id);
    const enabled = new Set(chatModeration.enabledCategoriesFor(settings));
    res.json({
      policy: communication.policyFor(user.column),
      categories: chatModeration.CATEGORIES
        .filter((value) => enabled.has(value))
        .map((value) => ({
          value,
          label: chatModeration.CATEGORY_META[value].label,
          description: chatModeration.CATEGORY_META[value].description
        })),
      monitoring: {
        scope: 'Direct student-to-student conversations only. Groups, channels and mixed-role conversations are outside this monitor.',
        humanReview: 'Reports and automated suggestions are reviewed by authorized school staff. Automation never decides discipline.'
      },
      confidentiality: 'Your report is visible only to authorized reviewers. The other student is not told who reported the message.',
      restriction: chatModeration.restrictionForStudent(restriction)
    });
  } catch (err) {
    console.error('[chat.js] community', err);
    res.status(500).json({ error: 'Could not load the community policy.' });
  }
});

// POST /api/chat/reports — a student reports a specific message in a direct
// classmate conversation. The client never supplies a severity, sender, school
// or reviewer; all of those are derived from trusted room/message records.
router.post('/reports', requireStudent, requireStudentActive, async (req, res) => {
  try {
    const user = currentUser(req);
    const schoolId = req.session.school_id;
    const roomId = String(req.body.roomId || '');
    const msgId = String(req.body.msgId || '');
    const category = String(req.body.category || '').trim();
    const explanation = String(req.body.explanation || '').trim().slice(0, 1000);
    const ongoing = req.body.ongoing === true;

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(msgId)) {
      return res.status(400).json({ error: 'Choose a message to report.' });
    }
    if (!chatModeration.CATEGORIES.includes(category)) {
      return res.status(400).json({ error: 'Choose a report category.' });
    }
    const settings = await chatModeration.settingsFor(schoolId);
    if (!chatModeration.enabledCategoriesFor(settings).includes(category)) {
      return res.status(400).json({ error: 'That report category is not available at your school.' });
    }

    const conversation = await chatModeration.resolveConversation(roomId, schoolId, { requireActive: true });
    if (!conversation.ok) return res.status(403).json({ error: conversation.reason });

    const participant = await RoomParticipant.findOne({
      roomId, userType: 'student', userIdentifier: user.id
    });
    if (!participant) return res.status(403).json({ error: 'You are not part of this conversation.' });

    const message = await Message.findOne({ _id: msgId, roomId }).select('senderType senderIdentifier content messageType createdAt');
    if (!message) return res.status(404).json({ error: 'Message not found in this conversation.' });
    if (message.senderType !== 'student' || String(message.senderIdentifier) === String(user.id)) {
      return res.status(400).json({ error: 'You can only report a message sent by the other student.' });
    }
    if (!conversation.ids.includes(String(message.senderIdentifier))) {
      return res.status(400).json({ error: 'The reported message does not belong to this conversation.' });
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentCount = await Report.countDocuments({
      schoolId, type: 'chat_report', reporterId: user.id, createdAt: { $gte: since }
    });
    if (recentCount >= 5) {
      return res.status(429).json({ error: 'You have sent several reports today. Please contact the school office directly if this is urgent.' });
    }
    const duplicate = await Report.findOne({
      schoolId, type: 'chat_report', reporterId: user.id, msgId: message._id, createdAt: { $gte: since }
    });
    if (duplicate) {
      return res.status(409).json({ error: 'You already reported this message. The school is reviewing it.' });
    }

    const reporter = await Student.findOne({ schoolId, studentId: user.id }).select('firstName lastName').lean();
    const reporterName = reporter ? `${reporter.firstName} ${reporter.lastName}`.trim() : 'Student';
    const result = await chatModeration.openCase({
      schoolId,
      roomId,
      category,
      severity: chatModeration.CATEGORY_META[category].severity,
      source: 'student_report',
      reportedStudentId: message.senderIdentifier,
      messageId: message._id,
      summary: `Student report: ${chatModeration.CATEGORY_META[category].label}.`,
      reporterId: user.id,
      reporterName,
      reporterType: 'student',
      explanation,
      ongoing,
      details: { category, reportedMessageAt: message.createdAt }
    });
    if (!result.ok) return res.status(403).json({ error: result.reason || 'This conversation cannot be reported.' });

    res.status(201).json({
      status: 'ok',
      received: true,
      message: 'Thank you. Your report has been sent to the school safety team for confidential review.'
    });
  } catch (err) {
    console.error('[chat.js] report', err);
    res.status(500).json({ error: 'Could not submit your report.' });
  }
});

// A student can see the status of their own reports without seeing reviewer
// notes, the other student's case history or any internal identifiers.
router.get('/reports/mine', requireStudent, requireStudentActive, async (req, res) => {
  try {
    const reports = await Report.find({
      schoolId: req.session.school_id,
      type: 'chat_report',
      reporterId: req.session.student_id
    }).sort({ createdAt: -1 }).limit(20).lean();
    const caseIds = [...new Set(reports.map((r) => String(r.caseId)).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
    const cases = await ModerationCase.find({
      schoolId: req.session.school_id,
      _id: { $in: caseIds }
    }).select('caseRef status category resolvedAt').lean();
    const map = new Map(cases.map((c) => [String(c._id), c]));
    res.json({
      reports: reports.map((r) => {
        const c = r.caseId ? map.get(String(r.caseId)) : null;
        return {
          category: r.category,
          categoryLabel: chatModeration.categoryLabel(r.category),
          createdAt: r.createdAt,
          status: c?.status || 'new',
          statusLabel: c ? chatModeration.statusLabel(c.status) : 'New',
          resolvedAt: c?.resolvedAt || null
        };
      })
    });
  } catch (err) {
    console.error('[chat.js] my reports', err);
    res.status(500).json({ error: 'Could not load your reports.' });
  }
});

// Kept for older clients, but it now returns only matrix-permitted people, so
// it can no longer be used to reach someone outside the communication policy.
router.get('/search-students', requireStudent, requireStudentActive, async (req, res) => {
  const { query } = req.query;
  try {
    const user = currentUser(req);
    const contacts = await communication.listContacts(req.session.school_id, user, query);
    const staff = contacts.filter(c => c.userType === 'admin').map(c => ({
      adminId: c.id,
      fullName: c.name,
      role: c.role,
      roleLabel: c.roleLabel,
      isOnline: c.online
    }));
    res.json({ students: staff, contacts });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/chat/room/create — open a direct conversation, subject to the
// communication matrix. Any account type may call it; the pair is checked
// server-side so the rule cannot be bypassed from the browser.
router.post('/room/create', requireAnyUser, requireChatAllowed, async (req, res) => {
  const { targetUserType, targetId, targetStudentId, targetAdminId, targetParentUsername, name } = req.body;
  try {
    const user = currentUser(req);
    const target = {
      userType: targetUserType || (targetAdminId ? 'admin' : targetParentUsername ? 'parent' : 'student'),
      id: targetId || targetAdminId || targetParentUsername || targetStudentId
    };
    if (!target.id) return res.status(400).json({ error: 'Who to message is required.' });

    const verdict = await communication.checkPair(user, target, req.session.school_id);
    if (!verdict.ok) {
      return res.status(403).json({ error: verdict.reason, code: 'communication_matrix' });
    }
    const restriction = await chatRestrictionFor(req);
    if (restriction) return restrictedResponse(res, restriction);

    // Reuse an existing direct room if there is one. The previous query could
    // match a group the target belonged to and return that group as the "direct
    // conversation", so the room type and the exact two-person membership are
    // checked here as well.
    const myRooms = await RoomParticipant.find({ userType: user.userType, userIdentifier: user.id }).select('roomId');
    const myRoomIds = myRooms.map((r) => r.roomId);
    const directRoomIds = await Room.find({
      _id: { $in: myRoomIds },
      schoolId: req.session.school_id,
      type: 'direct'
    }).distinct('_id');
    const existing = await RoomParticipant.findOne({
      roomId: { $in: directRoomIds },
      userType: target.userType,
      userIdentifier: String(target.id)
    });
    if (existing && await RoomParticipant.countDocuments({ roomId: existing.roomId }) === 2) {
      return res.json({ roomId: existing.roomId, existing: true });
    }

    const meName = user.userType === 'student' ? `${req.session.first_name} ${req.session.last_name}`.trim()
      : user.userType === 'parent' ? req.session.full_name
        : req.session.full_name;
    const them = await describeParticipant({ userType: target.userType, userIdentifier: String(target.id) });
    const room = await Room.create({
      schoolId: req.session.school_id,
      type: 'direct',
      name: name || (them ? `${meName || 'You'} & ${them.name}` : 'New conversation'),
      creatorType: user.userType,
      creatorId: user.id
    });
    await RoomParticipant.create({ roomId: room._id, userType: user.userType, userIdentifier: user.id, role: 'owner' });
    await RoomParticipant.create({ roomId: room._id, userType: target.userType, userIdentifier: String(target.id), role: 'member' });

    // Tell the other side a conversation has opened.
    if (target.userType === 'student') {
      const notif = await Notification.create({
        schoolId: req.session.school_id,
        type: 'chat',
        title: 'New message',
        content: `${meName || 'Someone'} started a conversation with you.`,
        recipientType: 'student',
        recipientId: String(target.id)
      });
      notifyStudents(req.session.school_id, { type: 'notification', notification: notif }, String(target.id));
    } else if (target.userType === 'parent') {
      const notif = await Notification.create({
        schoolId: req.session.school_id,
        type: 'chat',
        title: 'New message',
        content: `${meName || 'Someone'} started a conversation with you.`,
        recipientType: 'parent',
        recipientId: String(target.id)
      });
      notifyParent(req.session.school_id, { type: 'notification', notification: notif }, String(target.id));
    } else {
      const notif = await Notification.create({
        schoolId: req.session.school_id,
        type: 'chat',
        title: 'New message',
        content: `${meName || 'Someone'} started a conversation with you.`,
        recipientType: 'admin',
        recipientId: String(target.id)
      });
      notifyAdmins(req.session.school_id, { type: 'notification', notification: notif }, String(target.id));
    }
    res.json({ roomId: room._id, existing: false, other: them });
  } catch (err) {
    console.error('[chat.js] room/create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/chat/room/:id/info — describes one conversation for the context panel.
// Works for every account type (the older student-only /group get_info could not
// serve staff or parents). Authorisation is participation, checked server-side.
router.get('/room/:id/info', requireAnyUser, requireChatAllowed, async (req, res) => {
  try {
    const user = currentUser(req);
    const room = await roomInSchool(req.params.id, req.session.school_id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const me = await RoomParticipant.findOne({ roomId: room._id, userType: user.userType, userIdentifier: user.id });
    if (!me) return res.status(403).json({ error: 'Not a participant' });
    const parts = await RoomParticipant.find({ roomId: room._id });
    const members = [];
    for (const p of parts) {
      const described = await describeParticipant(p);
      if (described) members.push({ ...described, role: p.role });
    }
    members.sort((a, b) => (['owner', 'admin'].includes(b.role) - ['owner', 'admin'].includes(a.role)) || String(a.name).localeCompare(String(b.name)));
    res.json({
      room: {
        _id: room._id, type: room.type, name: room.name, description: room.description,
        avatar: room.avatar, isPublic: room.isPublic, createdAt: room.createdAt
      },
      myRole: me.role,
      memberCount: parts.length,
      members
    });
  } catch (err) {
    console.error('[chat.js] room info', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Actions: edit/delete/clear ----------
router.post('/actions', requireAnyUser, requireChatAllowed, async (req, res) => {
  const { action, msgId, roomId } = req.body;
  const content = cleanMessageContent(req.body.content);
  const user = currentUser(req);
  try {
    if (action === 'edit') {
      const msg = await Message.findById(msgId);
      if (!msg) return res.status(404).json({ error: 'Not found' });
      if (msg.senderType !== user.userType || msg.senderIdentifier !== user.id) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (!(await roomInSchool(msg.roomId, req.session.school_id))) {
        return res.status(404).json({ error: 'Not found' });
      }
      const restriction = await chatRestrictionFor(req);
      if (restriction) return restrictedResponse(res, restriction);
      if (!content) return res.status(400).json({ error: 'A message cannot be empty.' });
      if (String(req.body.content || '').length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({ error: `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.` });
      }
      msg.content = content;
      msg.isEdited = true;
      await msg.save();
      if (user.userType === 'student') {
        await chatModeration.evaluateStudentMessage({
          schoolId: req.session.school_id,
          roomId: msg.roomId,
          message: msg,
          senderName: `${req.session.first_name || ''} ${req.session.last_name || ''}`.trim()
        }).catch((err) => console.error('[chat.js] edit moderation', err.message));
      }
      const editedMsg = await populateMessage(msg);
      broadcastToRoom(req.session.school_id, msg.roomId, { type: 'message_edited', msgId: msg._id, content: msg.content, message: editedMsg }).catch(() => {});
      return res.json({ message: editedMsg });
    }
    if (action === 'delete') {
      const msg = await Message.findById(msgId);
      if (!msg) return res.status(404).json({ error: 'Not found' });
      if (msg.senderType !== user.userType || msg.senderIdentifier !== user.id) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (!(await roomInSchool(msg.roomId, req.session.school_id))) {
        return res.status(404).json({ error: 'Not found' });
      }
      msg.isDeleted = true;
      msg.content = 'This message was deleted';
      msg.mediaUrl = '';
      await msg.save();
      broadcastToRoom(req.session.school_id, msg.roomId, { type: 'message_deleted', msgId: msg._id }).catch(() => {});
      return res.json({ message: await populateMessage(msg) });
    }
    if (action === 'clear_room') {
      const room = await roomInSchool(roomId, req.session.school_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const part = await RoomParticipant.findOne({ roomId, userType: user.userType, userIdentifier: user.id });
      if (!part) return res.status(403).json({ error: 'Not a participant' });
      // Wiping a whole room erases everyone's history, so only the owner or an
      // admin may do it -- a plain member must not destroy the conversation.
      if (!['owner', 'admin'].includes(part.role)) {
        return res.status(403).json({ error: 'Only the room owner or an admin can clear the conversation.' });
      }
      await Message.deleteMany({ roomId });
      broadcastToRoom(req.session.school_id, roomId, { type: 'room_cleared', roomId }).catch(() => {});
      return res.json({ ok: true });
    }
    res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Group / Channel actions ----------
router.post('/group', requireStudent, requireStudentActive, async (req, res) => {
  const { action } = req.body;
  const { school_id } = req.session;
  try {
    // A messaging restriction stops new messages and new memberships, but it
    // must not trap a student in a group: reading, searching and leaving stay
    // available.
    const restriction = await chatRestrictionFor(req);
    if (restriction && ['create', 'join', 'add_members', 'remove_member'].includes(action)) {
      return restrictedResponse(res, restriction);
    }
    if (action === 'create') {
      const { name, description, type, avatar, isPublic, memberIds, staffIds } = req.body;
      const studentIds = Array.isArray(memberIds) ? memberIds : [];
      const staff = Array.isArray(staffIds) ? staffIds : [];
      // Only accounts enrolled at, or employed by, this school may join: an id
      // from another tenant must not become a participant in this school's room.
      const validStaff = staff.length
        ? await Admin.find({ schoolId: school_id, _id: { $in: staff } }).select('role')
        : [];
      const validStudents = studentIds.length
        ? (await Student.find({ schoolId: school_id, studentId: { $in: studentIds } }).select('studentId')).map(s => String(s.studentId))
        : [];
      // Direct classmate messages are allowed, but a student-only group is
      // still outside the monitored surface: only two-person direct rooms are
      // reviewed. Keeping a staff member in every student group means opening
      // direct chat did not silently create an unmonitored student space. The
      // staff member must be a real in-school account.
      if (validStudents.length > 0 && validStaff.length === 0) {
        return res.status(403).json({
          error: 'Student groups need a teacher in the group. Direct messages between two students are available separately.',
          code: 'communication_matrix'
        });
      }
      const room = await Room.create({
        schoolId: school_id, type: type === 'channel' ? 'channel' : 'group',
        name, description: description || '', avatar: avatar || '',
        creatorType: 'student', creatorId: req.session.student_id, isPublic: !!isPublic
      });
      await RoomParticipant.create({ roomId: room._id, userType: 'student', userIdentifier: req.session.student_id, role: 'owner' });
      for (const t of validStaff) {
        await RoomParticipant.create({ roomId: room._id, userType: 'admin', userIdentifier: String(t._id), role: 'admin' }).catch(() => {});
      }
      for (const mid of validStudents) {
        await RoomParticipant.create({ roomId: room._id, userType: 'student', userIdentifier: mid, role: 'member' }).catch(() => {});
      }
      await Message.create({ roomId: room._id, senderType: 'system', senderIdentifier: 'system', content: 'Welcome to the group!' });
      return res.json({ roomId: room._id, room });
    }
    if (action === 'get_info') {
      const { roomId } = req.body;
      const room = await roomInSchool(roomId, school_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const part = await RoomParticipant.findOne({ roomId, userType: 'student', userIdentifier: req.session.student_id });
      if (!part) return res.status(403).json({ error: 'Not a participant' });
      const members = await RoomParticipant.find({ roomId });
      const students = await Student.find({ schoolId: school_id, studentId: { $in: members.map(m => m.userIdentifier) } });
      const sMap = {};
      students.forEach(s => sMap[s.studentId] = s);
      const memberList = members.map(m => ({ userIdentifier: m.userIdentifier, role: m.role, name: sMap[m.userIdentifier] ? `${sMap[m.userIdentifier].firstName} ${sMap[m.userIdentifier].lastName}` : m.userIdentifier }));
      return res.json({ room, members: memberList });
    }
    if (action === 'join') {
      const { roomId } = req.body;
      const room = await roomInSchool(roomId, school_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      if (room.type === 'direct') return res.status(400).json({ error: 'Cannot join DM' });
      const exists = await RoomParticipant.findOne({ roomId, userType: 'student', userIdentifier: req.session.student_id });
      if (exists) return res.json({ ok: true });
      // Only a public group may be joined by discovering it. A private group is
      // invitation-only, so a room id alone must not grant entry.
      if (!room.isPublic) return res.status(403).json({ error: 'This group is private.' });
      await RoomParticipant.create({ roomId, userType: 'student', userIdentifier: req.session.student_id, role: 'member' }).catch(() => {});
      return res.json({ ok: true });
    }
    if (action === 'leave') {
      const { roomId } = req.body;
      if (!(await roomInSchool(roomId, school_id))) return res.status(404).json({ error: 'Not found' });
      await RoomParticipant.deleteOne({ roomId, userType: 'student', userIdentifier: req.session.student_id });
      return res.json({ ok: true });
    }
    if (action === 'add_members' || action === 'remove_member') {
      const { roomId, memberIds, memberId } = req.body;
      const room = await roomInSchool(roomId, school_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const part = await RoomParticipant.findOne({ roomId, userType: 'student', userIdentifier: req.session.student_id });
      if (!part || !['owner', 'admin'].includes(part.role)) {
        return res.status(403).json({ error: 'Only owner/admin can manage members.' });
      }
      if (action === 'add_members') {
        // Only students enrolled at this school may be added: an id from another
        // tenant must not become a participant in this school's room.
        const allowed = (await Student.find({ schoolId: school_id, studentId: { $in: memberIds || [] } }).select('studentId')).map(s => String(s.studentId));
        for (const mid of allowed) {
          await RoomParticipant.create({ roomId, userType: 'student', userIdentifier: mid, role: 'member' }).catch(() => {});
        }
      } else {
        await RoomParticipant.deleteOne({ roomId, userType: 'student', userIdentifier: memberId });
      }
      return res.json({ ok: true });
    }
    if (action === 'search_public') {
      const rooms = await Room.find({ schoolId: school_id, type: { $in: ['group', 'channel'] }, isPublic: true });
      return res.json({ rooms });
    }
    res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('[chat.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
