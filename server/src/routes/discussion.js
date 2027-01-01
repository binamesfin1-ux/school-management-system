const express = require('express');
const router = express.Router();
const { DiscussionPost, DiscussionComment, Student, Admin } = require('../models');
const { requireStudent, requireAdmin } = require('../middleware/auth');

// Fixed allowlist of reactions. The client mirrors these keys; anything else is
// rejected so a crafted request cannot grow the stored array unbounded.
const REACTION_KINDS = ['like', 'love', 'clap', 'idea', 'haha'];

// Who is reacting — a staff account or the logged-in student. Used both to
// compute "did I react" and to key the single-reaction-per-user rule.
function viewerIdentity(req) {
  if (req.session.admin_id) return { userType: 'admin', userId: String(req.session.admin_id) };
  return { userType: 'student', userId: String(req.session.student_id) };
}

// Collapses the stored per-user reaction rows into the shape the UI wants:
// per-kind totals, the viewer's own selection, and an overall count. The raw
// rows (which carry every reactor's id) are never sent to the client.
function summarizeReactions(list, me) {
  const counts = {};
  let mine = null;
  let total = 0;
  for (const r of (list || [])) {
    if (!REACTION_KINDS.includes(r.kind)) continue;
    counts[r.kind] = (counts[r.kind] || 0) + 1;
    total += 1;
    if (me && r.userType === me.userType && String(r.userId) === String(me.userId)) mine = r.kind;
  }
  return { counts, mine, total };
}

function shapePost(post, me) {
  const obj = post.toObject ? post.toObject() : { ...post };
  obj.reactions = summarizeReactions(obj.reactions, me);
  return obj;
}

function shapeComment(comment, me) {
  const obj = comment.toObject ? comment.toObject() : { ...comment };
  obj.reactions = summarizeReactions(obj.reactions, me);
  return obj;
}

// Applies a reaction toggle in memory: a second tap of the same kind clears it,
// a different kind replaces the previous one (one reaction per user per item).
function applyReaction(doc, kind, me) {
  const arr = Array.isArray(doc.reactions) ? doc.reactions : [];
  const existing = arr.find(r => r.userType === me.userType && String(r.userId) === String(me.userId));
  const remaining = arr.filter(r => !(r.userType === me.userType && String(r.userId) === String(me.userId)));
  if (!existing || existing.kind !== kind) {
    remaining.push({ userType: me.userType, userId: me.userId, kind });
  }
  doc.reactions = remaining;
}

// Rejects students who have been suspended or banned from the discussion center.
async function ensureDiscussionAllowed(req, res, next) {
  if (req.session.admin_id) return next();
  try {
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.session.student_id });
    if (student && student.discussionStatus === 'banned') {
      return res.status(403).json({ error: 'You have been banned from the discussion center.', discussionStatus: 'banned' });
    }
    if (student && student.discussionStatus === 'suspended') {
      return res.status(403).json({ error: 'Your discussion access is suspended.', discussionStatus: 'suspended' });
    }
    next();
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
}

async function authorInfo(req) {
  if (req.session.admin_id) {
    const a = await Admin.findById(req.session.admin_id);
    return { authorType: 'admin', authorId: String(a._id), authorName: a.fullName || a.username, authorImage: '' };
  }
  const s = await Student.findOne({ schoolId: req.session.school_id, studentId: req.session.student_id });
  return {
    authorType: 'student', authorId: req.session.student_id,
    authorName: s ? `${s.firstName} ${s.lastName}` : req.session.student_id,
    authorImage: s ? s.profileImage : ''
  };
}

// ------------------ Student routes ------------------

// GET /api/discussion — active posts with their active comments.
router.get('/', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const me = viewerIdentity(req);
    const posts = await DiscussionPost.find({ schoolId: school_id, status: 'active' }).sort({ pinned: -1, createdAt: -1 });
    const out = await Promise.all(posts.map(async (p) => {
      const comments = await DiscussionComment.find({ postId: p._id, status: 'active' }).sort({ createdAt: 1 });
      return { ...shapePost(p, me), comments: comments.map(c => shapeComment(c, me)) };
    }));
    res.json({ posts: out });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion — create a post.
router.post('/', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { title, body, mediaUrl } = req.body;
  const { school_id } = req.session;
  try {
    if (!title || !title.trim()) return res.status(400).json({ error: 'Title required.' });
    if (title.trim().length > 200) return res.status(400).json({ error: 'Title too long.' });
    if (body && body.length > 5000) return res.status(400).json({ error: 'Body too long.' });
    const info = await authorInfo(req);
    const post = await DiscussionPost.create({
      schoolId: school_id, title: title.trim(), body: body || '',
      mediaUrl: mediaUrl || '', ...info
    });
    res.json({ post: { ...post.toObject(), comments: [] } });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/:id/comments — add a comment.
router.post('/:id/comments', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { school_id } = req.session;
  const { body } = req.body;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (!body || !body.trim() || body.trim().length > 2000) {
      return res.status(400).json({ error: 'Comment must be 1-2000 chars.' });
    }
    const info = await authorInfo(req);
    const comment = await DiscussionComment.create({ postId: post._id, body: body.trim(), ...info, schoolId: school_id });
    res.json({ comment });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/:id/report — student reports a post.
router.post('/:id/report', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    post.reportCount = (post.reportCount || 0) + 1;
    post.status = 'reported';
    await post.save();
    res.json({ ok: true, reportCount: post.reportCount });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/comments/:cid/report
router.post('/comments/:cid/report', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id });
    if (!c) return res.status(404).json({ error: 'Not found' });
    c.reportCount = (c.reportCount || 0) + 1;
    c.status = 'reported';
    await c.save();
    res.json({ ok: true, reportCount: c.reportCount });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/discussion/:id — delete own post (students only their own; admins any).
router.delete('/:id', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    const isAdmin = !!req.session.admin_id;
    const isOwner = post.authorType === 'student' && String(post.authorId) === String(req.session.student_id);
    if (!isAdmin && !isOwner) return res.status(403).json({ error: 'Forbidden' });
    await DiscussionComment.deleteMany({ postId: post._id });
    await post.deleteOne();
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/discussion/comments/:cid — delete own comment (or admin).
router.delete('/comments/:cid', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id });
    if (!c) return res.status(404).json({ error: 'Not found' });
    const isAdmin = !!req.session.admin_id;
    const isOwner = c.authorType === 'student' && String(c.authorId) === String(req.session.student_id);
    if (!isAdmin && !isOwner) return res.status(403).json({ error: 'Forbidden' });
    await c.deleteOne();
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/discussion/:id — edit your own post (title/body).
router.put('/:id', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { school_id } = req.session;
  const { title, body } = req.body;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    const isAdmin = !!req.session.admin_id;
    const isOwner = post.authorType === 'student' && String(post.authorId) === String(req.session.student_id);
    if (!isAdmin && !isOwner) return res.status(403).json({ error: 'Forbidden' });
    if (title !== undefined) {
      if (!title || !title.trim()) return res.status(400).json({ error: 'Title required.' });
      if (title.trim().length > 200) return res.status(400).json({ error: 'Title too long.' });
      post.title = title.trim();
    }
    if (body !== undefined) {
      if (body && body.length > 5000) return res.status(400).json({ error: 'Body too long.' });
      post.body = body || '';
    }
    post.editedAt = new Date();
    await post.save();
    res.json({ post: shapePost(post, viewerIdentity(req)) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/discussion/comments/:cid — edit your own comment.
router.put('/comments/:cid', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { school_id } = req.session;
  const { body } = req.body;
  try {
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id });
    if (!c) return res.status(404).json({ error: 'Not found' });
    const isAdmin = !!req.session.admin_id;
    const isOwner = c.authorType === 'student' && String(c.authorId) === String(req.session.student_id);
    if (!isAdmin && !isOwner) return res.status(403).json({ error: 'Forbidden' });
    if (!body || !body.trim() || body.trim().length > 2000) {
      return res.status(400).json({ error: 'Comment must be 1-2000 chars.' });
    }
    c.body = body.trim();
    c.editedAt = new Date();
    await c.save();
    res.json({ comment: shapeComment(c, viewerIdentity(req)) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/:id/reactions — toggle a reaction on a post.
router.post('/:id/reactions', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { school_id } = req.session;
  const { kind } = req.body;
  try {
    if (!REACTION_KINDS.includes(kind)) return res.status(400).json({ error: 'Invalid reaction.' });
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id, status: 'active' });
    if (!post) return res.status(404).json({ error: 'Not found' });
    const me = viewerIdentity(req);
    applyReaction(post, kind, me);
    await post.save();
    res.json({ ok: true, reactions: summarizeReactions(post.reactions, me) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/comments/:cid/reactions — toggle a reaction on a comment.
router.post('/comments/:cid/reactions', requireStudent, ensureDiscussionAllowed, async (req, res) => {
  const { school_id } = req.session;
  const { kind } = req.body;
  try {
    if (!REACTION_KINDS.includes(kind)) return res.status(400).json({ error: 'Invalid reaction.' });
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id, status: 'active' });
    if (!c) return res.status(404).json({ error: 'Not found' });
    const me = viewerIdentity(req);
    applyReaction(c, kind, me);
    await c.save();
    res.json({ ok: true, reactions: summarizeReactions(c.reactions, me) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ------------------ Admin moderation routes ------------------

// ------------------ Admin participation (create topics + reply) ------------------
// Admins/teachers can start topics and reply to comments just like students. The
// resulting posts/comments are marked active so students see them immediately.

// GET /api/discussion/admin/feed — all posts with their comments (participation view).
router.get('/admin/feed', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  try {
    const me = viewerIdentity(req);
    const posts = await DiscussionPost.find({ schoolId: school_id }).sort({ pinned: -1, createdAt: -1 });
    const out = await Promise.all(posts.map(async (p) => {
      const comments = await DiscussionComment.find({ postId: p._id }).sort({ createdAt: 1 });
      return { ...shapePost(p, me), comments: comments.map(c => shapeComment(c, me)) };
    }));
    res.json({ posts: out });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/posts — create a topic as an admin/teacher.
router.post('/admin/posts', requireAdmin, async (req, res) => {
  const { title, body, mediaUrl } = req.body;
  const { school_id } = req.session;
  try {
    if (!title || !title.trim()) return res.status(400).json({ error: 'Title required.' });
    if (title.trim().length > 200) return res.status(400).json({ error: 'Title too long.' });
    if (body && body.length > 5000) return res.status(400).json({ error: 'Body too long.' });
    const info = await authorInfo(req);
    const post = await DiscussionPost.create({
      schoolId: school_id, title: title.trim(), body: body || '',
      mediaUrl: mediaUrl || '', status: 'active', ...info
    });
    res.json({ post: { ...post.toObject(), comments: [] } });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/posts/:id/comments — reply as an admin/teacher.
router.post('/admin/posts/:id/comments', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { body } = req.body;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (!body || !body.trim() || body.trim().length > 2000) {
      return res.status(400).json({ error: 'Comment must be 1-2000 chars.' });
    }
    const info = await authorInfo(req);
    const comment = await DiscussionComment.create({ postId: post._id, body: body.trim(), ...info, schoolId: school_id, status: 'active' });
    res.json({ comment });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ------------------ Admin participation (create topics + reply) ------------------

// GET /api/discussion/members — online users (for the live-call picker).
router.get('/members', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const { getOnlineUsers } = require('../ws');
    const online = getOnlineUsers(String(school_id));
    const admins = await Admin.find({ _id: { $in: online.admins } }).select('fullName username role');
    const students = await Student.find({ schoolId: school_id, studentId: { $in: online.students } }).select('firstName lastName studentId profileImage');
    const adminMembers = admins.map(a => ({ userType: 'admin', userId: String(a._id), name: a.fullName || a.username, role: a.role }));
    const studentMembers = students.map(s => ({ userType: 'student', userId: s.studentId, name: `${s.firstName} ${s.lastName}`, profileImage: s.profileImage || '' }));
    res.json({ members: [...adminMembers, ...studentMembers] });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/discussion/admin/review — posts (all statuses, incl. reported/hidden)
// and reported/hidden comments for moderation review.
router.get('/admin/review', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  try {
    const me = viewerIdentity(req);
    const posts = await DiscussionPost.find({ schoolId: school_id }).sort({ pinned: -1, createdAt: -1 });
    const hiddenComments = await DiscussionComment.find({ schoolId: school_id, status: { $ne: 'active' } }).sort({ createdAt: -1 });
    res.json({ posts: posts.map(p => shapePost(p, me)), hiddenComments: hiddenComments.map(c => shapeComment(c, me)) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/:id — moderate a post: hide | restore | remove.
router.post('/admin/:id', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { action } = req.body;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    if (action === 'removed') {
      await DiscussionComment.deleteMany({ postId: post._id });
      await post.deleteOne();
      return res.json({ ok: true, removed: true });
    }
    if (action === 'active' || action === 'hidden') {
      post.status = action;
      post.reportCount = 0;
      await post.save();
      return res.json({ ok: true, post });
    }
    res.status(400).json({ error: 'Invalid action.' });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/comment/:cid — moderate a comment: hide | restore | remove.
router.post('/admin/comment/:cid', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { action } = req.body;
  try {
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id });
    if (!c) return res.status(404).json({ error: 'Not found' });
    if (action === 'removed') {
      await c.deleteOne();
      return res.json({ ok: true, removed: true });
    }
    if (action === 'active' || action === 'hidden') {
      c.status = action;
      c.reportCount = 0;
      await c.save();
      return res.json({ ok: true, comment: c });
    }
    res.status(400).json({ error: 'Invalid action.' });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/:id/pin — pin or unpin a topic (staff announcement).
router.post('/admin/:id/pin', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { pinned } = req.body;
  try {
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    post.pinned = !!pinned;
    post.pinnedAt = post.pinned ? new Date() : null;
    await post.save();
    res.json({ ok: true, post: shapePost(post, viewerIdentity(req)) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/:id/reactions — staff reaction on a post.
router.post('/admin/:id/reactions', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { kind } = req.body;
  try {
    if (!REACTION_KINDS.includes(kind)) return res.status(400).json({ error: 'Invalid reaction.' });
    const post = await DiscussionPost.findOne({ _id: req.params.id, schoolId: school_id });
    if (!post) return res.status(404).json({ error: 'Not found' });
    const me = viewerIdentity(req);
    applyReaction(post, kind, me);
    await post.save();
    res.json({ ok: true, reactions: summarizeReactions(post.reactions, me) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/discussion/admin/comment/:cid/reactions — staff reaction on a comment.
router.post('/admin/comment/:cid/reactions', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { kind } = req.body;
  try {
    if (!REACTION_KINDS.includes(kind)) return res.status(400).json({ error: 'Invalid reaction.' });
    const c = await DiscussionComment.findOne({ _id: req.params.cid, schoolId: school_id });
    if (!c) return res.status(404).json({ error: 'Not found' });
    const me = viewerIdentity(req);
    applyReaction(c, kind, me);
    await c.save();
    res.json({ ok: true, reactions: summarizeReactions(c.reactions, me) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Admin user moderation (ban / suspend) ----------

// List all students with their discussion moderation status.
router.get('/admin/users', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  try {
    const students = await Student.find({ schoolId: school_id }).select('studentId firstName lastName grade section discussionStatus discussionReason');
    const online = (() => { try { return require('../ws').getOnlineUsers(String(school_id)); } catch  { return { students: [] }; } })();
    const onlineSet = new Set(online.students || []);
    res.json({ users: students.map(s => ({
      studentId: s.studentId,
      name: `${s.firstName} ${s.lastName}`,
      grade: s.grade,
      section: s.section,
      status: s.discussionStatus || 'normal',
      reason: s.discussionReason || '',
      online: onlineSet.has(s.studentId)
    })) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Set / clear a student's discussion status: normal | suspended | banned.
router.post('/admin/user/:studentId', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const { studentId } = req.params;
  const { status, reason } = req.body;
  try {
    if (!['normal', 'suspended', 'banned'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status.' });
    }
    const student = await Student.findOne({ schoolId: school_id, studentId });
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    student.discussionStatus = status;
    student.discussionReason = (reason || '').trim();
    await student.save();
    res.json({ ok: true, studentId, status, reason: student.discussionReason });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
