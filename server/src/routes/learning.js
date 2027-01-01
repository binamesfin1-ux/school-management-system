const express = require('express');
const router = express.Router();
const { LearningResource, ResourceReaction, ResourceComment, Subject } = require('../models');
const { requireStudent } = require('../middleware/auth');
const { uploadFields } = require('../utils/learningUpload');
const { resourceQuery } = require('../utils/resourceFilter');
const { notifyRoles } = require('../services/notify');
const path = require('path');

function fileTypeFromExt(fileName) {
  const ext = (path.extname(fileName || '').toLowerCase()).replace('.', '');
  if (['pdf'].includes(ext)) return 'book';
  if (['mp4', 'avi', 'mov', 'mkv', 'webm'].includes(ext)) return 'video';
  if (['mp3', 'aac', 'wav', 'ogg', 'flac'].includes(ext)) return 'audio';
  if (['doc', 'docx', 'txt', 'ppt', 'pptx', 'xls', 'xlsx'].includes(ext)) return 'document';
  return 'other';
}

function categoryFromFileType(fileType) {
  const map = { book: '#books', video: '#videos', audio: '#audios', document: '#documents', other: '#others' };
  return map[fileType] || '#others';
}

router.get('/', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const resources = await LearningResource
      .find(resourceQuery(school_id, req.query, 'approved'))
      .sort({ createdAt: -1 });
    // Comment counts are aggregated in one pass instead of a countDocuments
    // per resource, and reactions are no longer part of this payload at all.
    const commentCounts = await ResourceComment.aggregate([
      { $match: { resourceId: { $in: resources.map((r) => r._id) } } },
      { $group: { _id: '$resourceId', n: { $sum: 1 } } }
    ]);
    const byResource = new Map(commentCounts.map((c) => [String(c._id), c.n]));

    res.json({
      resources: resources.map((r) => ({
        ...r.toObject(),
        commentCount: byResource.get(String(r._id)) || 0,
        viewCount: r.viewCount || 0,
        downloadCount: r.downloadCount || 0
      }))
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/learning/subjects — the catalogue a student picks from when tagging
// an upload or filtering the library. Students cannot call /admin/subjects.
router.get('/subjects', requireStudent, async (req, res) => {
  try {
    const subjects = await Subject.find({ schoolId: req.session.school_id }).sort({ gradeLevel: 1, name: 1 });
    res.json({ subjects });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/learning/mine — everything this student uploaded, pending and
// rejected included, so the "awaiting review" state can be shown honestly
// instead of inferred from a library that only ever returns approved rows.
router.get('/mine', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const resources = await LearningResource
      .find({ schoolId: school_id, uploadedByType: 'student', uploadedById: student_id })
      .sort({ createdAt: -1 });
    res.json({ resources });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// A published resource of the caller's own school, or null. Every mutating
// endpoint resolves the target through this so a student cannot comment on —
// or inflate the counters of — a resource id from another school or one that is
// still pending admin review.
async function findApproved(schoolId, resourceId) {
  if (!resourceId) return null;
  return await LearningResource.findOne({ _id: resourceId, schoolId, status: 'approved' });
}

// POST /api/learning/view — record that a student opened a resource.
router.post('/view', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const resource = await findApproved(school_id, req.body.resourceId);
    if (!resource) return res.status(404).json({ error: 'Resource not found.' });
    await LearningResource.updateOne({ _id: resource._id }, { $inc: { viewCount: 1 } });
    const viewCount = (resource.viewCount || 0) + 1;
    try {
      const { notifyStudents } = require('../ws');
      notifyStudents(school_id, { type: 'learning_count', resourceId: resource._id, viewCount }, null);
    } catch  { /* non-fatal */ }
    res.json({ ok: true, viewCount });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/learning/download — record a download and hand back the path. The
// counter is bumped through the API rather than on a raw /uploads link, which
// the static handler serves without knowing who asked.
router.post('/download', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const resource = await findApproved(school_id, req.body.resourceId);
    if (!resource) return res.status(404).json({ error: 'Resource not found.' });
    if (!resource.filePath) return res.status(400).json({ error: 'This resource has no file to download.' });
    await LearningResource.updateOne({ _id: resource._id }, { $inc: { downloadCount: 1 } });
    const downloadCount = (resource.downloadCount || 0) + 1;
    try {
      const { notifyStudents } = require('../ws');
      notifyStudents(school_id, { type: 'learning_count', resourceId: resource._id, downloadCount }, null);
    } catch  { /* non-fatal */ }
    res.json({ ok: true, downloadCount, filePath: resource.filePath });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/request', requireStudent, uploadFields, async (req, res) => {
  const { title, description, source, subjectId, gradeLevel } = req.body;
  const { school_id, student_id } = req.session;
  try {
    const pending = await LearningResource.findOne({ schoolId: school_id, uploadedById: student_id, status: 'pending' });
    if (pending) return res.status(400).json({ error: 'You already have a resource awaiting review.' });
    if (!title) return res.status(400).json({ error: 'Title required.' });

    const file = req.files && (req.files.file && req.files.file[0]);
    const thumb = req.files && (req.files.thumbnail && req.files.thumbnail[0]);
    if (!file) return res.status(400).json({ error: 'Please choose a file to share.' });

    const filePath = '/uploads/learning/' + file.filename;
    const thumbnailPath = thumb ? '/uploads/learning/thumbs/' + thumb.filename : '';
    const ft = fileTypeFromExt(file.originalname) || 'other';
    const student = await require('../models').Student.findOne({ schoolId: school_id, studentId: student_id });
    // Resolve the subject name against the caller's own school so a crafted id
    // cannot attach another school's subject label to a resource.
    const subject = subjectId ? await Subject.findOne({ _id: subjectId, schoolId: school_id }) : null;
    const resource = await LearningResource.create({
      schoolId: school_id, title, description: description || '',
      source: source || '',
      fileName: file.originalname,
      filePath, fileType: ft,
      thumbnailPath, category: categoryFromFileType(ft),
      subjectId: subject ? subject._id : null,
      subjectName: subject ? subject.name : '',
      gradeLevel: gradeLevel ? Number(gradeLevel) : null,
      uploadedByType: 'student', uploadedById: student_id,
      uploaderName: student ? `${student.firstName} ${student.lastName}` : student_id,
      status: 'pending'
    });
    // Let the people who can review it know, in-app and by email.
    try {
      const who = `${resource.uploaderName || 'A student'} submitted "${resource.title}" for review.`;
      for (const [roles, link] of [
        [['academics'], '/academics/learning-resources'],
        [['homeroom_teacher', 'subject_teacher'], '/teacher/learning-resources']
      ]) {
        await notifyRoles({
          schoolId: school_id,
          roles,
          category: 'resources',
          type: 'media',
          title: 'New learning resource for review',
          content: who,
          link
        });
      }
    } catch (err) {
      console.error('[learning.js] review notify failed:', err.message);
    }
    res.json({ resource });
  } catch (err) {
    console.error('[learning.js] request error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/comment', requireStudent, async (req, res) => {
  const { resourceId, text } = req.body;
  const { school_id, student_id } = req.session;
  try {
    const trimmed = String(text || '').trim();
    if (!trimmed || trimmed.length > 1000) return res.status(400).json({ error: 'Comment must be 1-1000 chars.' });
    const resource = await findApproved(school_id, resourceId);
    if (!resource) return res.status(404).json({ error: 'Resource not found.' });
    const student = await require('../models').Student.findOne({ schoolId: school_id, studentId: student_id });
    const comment = await ResourceComment.create({
      resourceId: resource._id, userType: 'student', userId: student_id,
      commenterName: student ? `${student.firstName} ${student.lastName}` : student_id,
      commenterImage: student ? student.profileImage : '',
      commentText: trimmed
    });
    const commentCount = await ResourceComment.countDocuments({ resourceId: resource._id });
    res.json({ comment, commentCount });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/comments', requireStudent, async (req, res) => {
  const { resourceId } = req.query;
  try {
    const resource = await findApproved(req.session.school_id, resourceId);
    if (!resource) return res.status(404).json({ error: 'Resource not found.' });
    const comments = await ResourceComment.find({ resourceId: resource._id }).sort({ createdAt: -1 });
    res.json({ comments });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// A student may delete a resource they uploaded (pending or their own approved one).
router.delete('/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const r = await LearningResource.findOne({ _id: req.params.id, schoolId: school_id });
    if (!r) return res.status(404).json({ error: 'Not found' });
    if (String(r.uploadedById) !== String(student_id) || r.uploadedByType !== 'student') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    await LearningResource.deleteOne({ _id: r._id });
    await ResourceReaction.deleteMany({ resourceId: r._id });
    await ResourceComment.deleteMany({ resourceId: r._id });
    // Best-effort file cleanup
    try {
      const fs = require('fs');
      if (r.filePath) {
        const f = r.filePath.replace('/uploads/learning/', '');
        fs.unlinkSync(require('path').resolve(__dirname, '..', '..', 'uploads', 'learning', f));
      }
      if (r.thumbnailPath) {
        const t = r.thumbnailPath.replace('/uploads/learning/thumbs/', '');
        fs.unlinkSync(require('path').resolve(__dirname, '..', '..', 'uploads', 'learning', 'thumbs', t));
      }
    } catch  {}
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
