import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import '../pages.css';
import '../learning.css';

const CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: '#books', label: 'Books' },
  { key: '#videos', label: 'Videos' },
  { key: '#audios', label: 'Audios' },
  { key: '#documents', label: 'Documents' },
  { key: '#others', label: 'Others' },
];

const GRADES = Array.from({ length: 12 }, (_, i) => i + 1);

const initials = (name) =>
  (name || '?').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();

const typeGlyph = (r) => {
  if (r.fileType === 'video') return '🎬';
  if (r.fileType === 'audio') return '🎧';
  if (r.fileType === 'book') return '📖';
  if (r.fileType === 'document') return '📄';
  return '📁';
};

const isVideoResource = (r) =>
  r.fileType === 'video' || (r.filePath && /\.(mp4|webm|mov)(\?|$)/i.test(r.filePath));

function ResourceCard({ resource, session, onCount, onComment, onDelete }) {
  const [showComments, setShowComments] = useState(false);
  const [comments, setComments] = useState([]);
  const [commentText, setCommentText] = useState('');
  const [loadingComments, setLoadingComments] = useState(false);
  const [posting, setPosting] = useState(false);

  const canDelete = resource.uploadedByType === 'student' && String(resource.uploadedById) === String(session?.student_id);

  const toggleComments = async () => {
    if (showComments) { setShowComments(false); return; }
    setShowComments(true);
    setLoadingComments(true);
    try {
      const res = await api.get(`/learning/comments?resourceId=${resource._id}`);
      setComments(res.data.comments || []);
    } catch  { setComments([]); }
    setLoadingComments(false);
  };

  const postComment = async () => {
    if (!commentText.trim() || posting) return;
    setPosting(true);
    try {
      const res = await api.post('/learning/comment', { resourceId: resource._id, text: commentText.trim() });
      if (res.data.comment) setComments(prev => [res.data.comment, ...prev]);
      // Keep the badge honest without waiting for the next list fetch.
      onComment(resource._id, typeof res.data.commentCount === 'number' ? res.data.commentCount : comments.length + 1);
      setCommentText('');
    } catch (e) {
      alert(e.response?.data?.error || 'Could not post your comment.');
    } finally {
      setPosting(false);
    }
  };

  const openResource = async () => {
    if (!resource.filePath) return;
    // Count the view, then hand the browser the file. The count is awaited so
    // the badge does not lag a beat behind the click.
    await onCount(resource._id, 'view');
    window.open(assetUrl(resource.filePath), '_blank', 'noopener');
  };

  const downloadResource = async () => {
    if (!resource.filePath) return;
    const res = await onCount(resource._id, 'download');
    const a = document.createElement('a');
    a.href = assetUrl(res?.filePath || resource.filePath);
    a.download = resource.fileName || '';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // fileType is the singular media kind ('book'/'video'/...), while category is
  // the '#'-prefixed bucket the tabs use. The old code compared fileType to
  // '#videos', which never matched, so every video fell back to the path regex.
  const isAudio = resource.fileType === 'audio' || (resource.filePath && /\.(mp3|wav|ogg)(\?|$)/i.test(resource.filePath));

  const stats = [
    { key: 'views', label: 'view', count: resource.viewCount || 0 },
    { key: 'downloads', label: 'download', count: resource.downloadCount || 0 },
    { key: 'comments', label: 'comment', count: resource.commentCount || 0 }
  ];

  return (
    <article className="lr-card">
      <div className="lr-cover" onClick={openResource} style={{ cursor: resource.filePath ? 'pointer' : 'default' }}>
        {resource.thumbnailPath
          ? <img src={assetUrl(resource.thumbnailPath)} alt="" loading="lazy" />
          : <span className="lr-cover-glyph">{typeGlyph(resource)}</span>}
        <div className="lr-cover-badges">
          <span className="tag tag-dark" style={{ background: 'rgba(2,6,23,.62)', color: '#fff', backdropFilter: 'blur(6px)' }}>{resource.fileType || 'file'}</span>
          {resource.gradeLevel && <span className="tag tag-dark" style={{ background: 'rgba(2,6,23,.62)', color: '#fff', backdropFilter: 'blur(6px)' }}>Grade {resource.gradeLevel}</span>}
        </div>
      </div>

      <div className="lr-card-body">
        <div className="lr-byline">
          <span className="lr-ava">{initials(resource.uploaderName)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="lr-byline-name">{resource.uploaderName}</div>
            {resource.fileName && (
              <div className="lr-byline-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{resource.fileName}</div>
            )}
          </div>
          {canDelete && (
            <button
              className="btn btn-ghost btn-sm"
              style={{ color: 'var(--danger)', padding: '4px 8px' }}
              onClick={() => onDelete(resource._id)}
              title="Delete this resource"
            >
              <Icon name="trash" size={15} />
            </button>
          )}
        </div>

        <h4 className="lr-card-title">{resource.title}</h4>
        {resource.description && <p className="lr-card-desc">{resource.description}</p>}

        <div className="lr-meta">
          {resource.subjectName && <span className="tag tag-blue">{resource.subjectName}</span>}
          {resource.source && <span className="tag tag-amber" title="Source">{resource.source}</span>}
        </div>

        {isAudio && resource.filePath && (
          <audio src={assetUrl(resource.filePath)} controls style={{ width: '100%' }} />
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={openResource} disabled={!resource.filePath}>
            <Icon name="eye" size={15} /> View
          </button>
          <button className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={downloadResource} disabled={!resource.filePath}>
            <Icon name="download" size={15} /> Download
          </button>
        </div>

        <div className="lr-foot">
          <div className="lr-inline-stats">
            <span><Icon name="eye" size={14} /> {stats[0].count}</span>
            <span><Icon name="download" size={14} /> {stats[1].count}</span>
          </div>
          <button
            onClick={toggleComments}
            aria-expanded={showComments}
            className="lr-seg-btn"
            style={{
              marginLeft: 'auto',
              color: showComments ? 'var(--primary)' : 'var(--text-muted)',
              background: showComments ? 'color-mix(in srgb, var(--primary) 15%, transparent)' : 'transparent'
            }}
          >
            <Icon name="comment" size={14} /> {stats[2].count}
          </button>
        </div>

        {showComments && (
          <div className="lr-comments">
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Comments</div>
            {loadingComments ? <div className="spinner" style={{ margin: 8 }} /> : (
              <div style={{ maxHeight: 220, overflowY: 'auto', marginBottom: 10 }}>
                {comments.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No comments yet. Be the first.</div>}
                {comments.map((c, i) => (
                  <div key={c._id || i} className="lr-comment">
                    {c.commenterImage
                      ? <img src={c.commenterImage} alt="" style={{ width: 24, height: 24, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
                      : <div style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--primary)', color: '#fff', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {initials(c.commenterName)}
                        </div>}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{c.commenterName || 'Student'}</div>
                      <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{c.commentText}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <textarea
                placeholder="Write a comment..."
                value={commentText}
                rows={2}
                maxLength={1000}
                onChange={e => setCommentText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); postComment(); } }}
                style={{ flex: 1, fontSize: 13, resize: 'vertical' }}
              />
              <button className="btn btn-primary btn-sm" onClick={postComment} disabled={!commentText.trim() || posting}>
                {posting ? 'Posting…' : 'Post'}
              </button>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
              Enter to post · Shift+Enter for a new line · {commentText.length}/1000
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

function LearningContent() {
  const { session } = useAuth();
  const [resources, setResources] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeCategory, setActiveCategory] = useState('all');
  const [subjects, setSubjects] = useState([]);
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const [uploadForm, setUploadForm] = useState({ title: '', category: '#documents', sourceName: '', description: '', subjectId: '', gradeLevel: '' });
  const [chosenFile, setChosenFile] = useState(null);
  const [thumbFile, setThumbFile] = useState(null);
  const [hasPending, setHasPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const videoRefs = useRef({});

  const fetchResources = async () => {
    try {
      const res = await api.get('/learning');
      setResources(res.data.resources || []);
    } catch  {}
    setLoading(false);
  };

  // The student's own submissions are not in the approved-only library, so a
  // separate call tells us whether one is still awaiting review.
  const fetchMine = async () => {
    try {
      const res = await api.get('/learning/mine');
      setHasPending((res.data.resources || []).some(r => r.status === 'pending'));
    } catch  {}
  };

  useEffect(() => {
    fetchResources();
    fetchMine();
    api.get('/learning/subjects').then(res => setSubjects(res.data.subjects || [])).catch(() => {});
  }, []);


  // Records a view or a download and patches the counter in place. Returns the
  // API response so the caller can use the (possibly normalised) file path.
  const handleCount = async (resourceId, kind) => {
    try {
      const res = await api.post(`/learning/${kind}`, { resourceId });
      const field = kind === 'view' ? 'viewCount' : 'downloadCount';
      const count = res.data[field];
      if (typeof count === 'number') {
        setResources(prev => prev.map(r => (r._id === resourceId ? { ...r, [field]: count } : r)));
      }
      return res.data;
    } catch  {
      return null;
    }
  };

  const handleCommentCount = (resourceId, commentCount) => {
    setResources(prev => prev.map(r => (r._id === resourceId ? { ...r, commentCount } : r)));
  };

  const deleteResource = async (id) => {
    if (!window.confirm('Delete this resource? This cannot be undone.')) return;
    try {
      await api.delete(`/learning/${id}`);
      setResources(prev => prev.filter(r => r._id !== id));
    } catch  {}
  };

  const submitUpload = async () => {
    if (!uploadForm.title.trim()) return;
    if (!chosenFile) { alert('Please choose a file to share.'); return; }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', chosenFile);
      if (thumbFile) fd.append('thumbnail', thumbFile);
      fd.append('title', uploadForm.title);
      fd.append('description', uploadForm.description);
      fd.append('source', uploadForm.sourceName);
      if (uploadForm.subjectId) fd.append('subjectId', uploadForm.subjectId);
      if (uploadForm.gradeLevel) fd.append('gradeLevel', uploadForm.gradeLevel);
      await api.post('/learning/request', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setShowUpload(false);
      setUploadForm({ title: '', category: '#documents', sourceName: '', description: '', subjectId: '', gradeLevel: '' });
      setChosenFile(null);
      setThumbFile(null);
      fetchResources();
      fetchMine();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to submit resource.');
    }
    setUploading(false);
  };

  // Category tabs use the '#'-prefixed bucket stored on the resource, while
  // subject / grade / keyword narrow the same list further. All filtering is
  // client-side so typing in the search box does not refetch on every keystroke.
  const filtered = resources.filter(r => {
    if (activeCategory !== 'all' && r.category !== activeCategory) return false;
    if (subjectFilter !== 'all' && String(r.subjectId || '') !== subjectFilter) return false;
    if (gradeFilter !== 'all' && String(r.gradeLevel || '') !== gradeFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${r.title || ''} ${r.description || ''} ${r.source || ''} ${r.subjectName || ''} ${r.uploaderName || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const videoResources = filtered.filter(isVideoResource);
  const otherResources = filtered.filter(r => !videoResources.includes(r));

  const subjectCount = new Set(resources.map(r => r.subjectId).filter(Boolean)).size;
  const videoCount = resources.filter(isVideoResource).length;
  const bookCount = resources.filter(r => r.fileType === 'book').length;

  useEffect(() => {
    if (videoResources.length === 0) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const video = entry.target;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      });
    }, { threshold: 0.65 });

    Object.values(videoRefs.current).forEach(v => { if (v) observer.observe(v); });
    return () => observer.disconnect();
  }, [videoResources]);

  if (loading) {
    return (
      <div className="page">
        <div className="lr-stats">
          {[0, 1, 2, 3].map((i) => <div key={i} className="lr-skel-card lr-skel" style={{ height: 74 }} />)}
        </div>
        <div className="lr-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="lr-skel-card">
              <div className="lr-skel" style={{ aspectRatio: '16 / 10' }} />
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="lr-skel" style={{ height: 14, width: '70%', borderRadius: 6 }} />
                <div className="lr-skel" style={{ height: 12, width: '45%', borderRadius: 6 }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const showVideos = videoResources.length > 0 && activeCategory !== '#books' && activeCategory !== '#audios';

  return (
    <div className="page fade-in">
      <header className="lr-hero">
        <div className="lr-hero-row">
          <div>
            <div className="page-kicker"><Icon name="book" size={13} /> Study material</div>
            <h1 className="lr-hero-title">Learning Resources</h1>
            <p className="lr-hero-sub">
              Books, videos, audios and documents shared by your teachers and classmates — all in one place.
            </p>
          </div>
          <div className="lr-hero-actions">
            <button className="btn btn-primary" onClick={() => setShowUpload(true)}><Icon name="plus" size={16} /> Share Resource</button>
          </div>
        </div>
      </header>

      <div className="lr-stats">
        <div className="lr-stat" style={{ '--stat-accent': 'var(--primary)' }}>
          <span className="lr-stat-icon"><Icon name="layers" size={19} /></span>
          <div>
            <div className="lr-stat-value">{resources.length}</div>
            <div className="lr-stat-label">Resources</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--secondary)' }}>
          <span className="lr-stat-icon"><Icon name="book" size={19} /></span>
          <div>
            <div className="lr-stat-value">{bookCount}</div>
            <div className="lr-stat-label">Books</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--amber)' }}>
          <span className="lr-stat-icon"><Icon name="video" size={19} /></span>
          <div>
            <div className="lr-stat-value">{videoCount}</div>
            <div className="lr-stat-label">Videos</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--accent)' }}>
          <span className="lr-stat-icon"><Icon name="clipboard" size={19} /></span>
          <div>
            <div className="lr-stat-value">{subjectCount}</div>
            <div className="lr-stat-label">Subjects</div>
          </div>
        </div>
      </div>

      <div className="lr-toolbar">
        <div className="lr-seg">
          {CATEGORIES.map(cat => (
            <button key={cat.key} className={`lr-seg-btn ${activeCategory === cat.key ? 'is-active' : ''}`} onClick={() => setActiveCategory(cat.key)}>{cat.label}</button>
          ))}
        </div>
      </div>

      <div className="lr-toolbar">
        <label className="lr-search">
          <Icon name="search" size={16} className="lr-search-icon" />
          <input type="search" placeholder="Search by title, source or keyword…" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <select value={subjectFilter} onChange={e => setSubjectFilter(e.target.value)} style={{ maxWidth: 220 }}>
          <option value="all">All subjects</option>
          {subjects.map(s => <option key={s._id} value={s._id}>{s.name}{s.gradeLevel ? ` (Grade ${s.gradeLevel})` : ''}</option>)}
        </select>
        <select value={gradeFilter} onChange={e => setGradeFilter(e.target.value)} style={{ maxWidth: 160 }}>
          <option value="all">All grades</option>
          {GRADES.map(g => <option key={g} value={String(g)}>Grade {g}</option>)}
        </select>
      </div>

      {hasPending && (
        <div className="lr-notice">
          <Icon name="clock" size={16} />
          <span>Your upload is awaiting review by your teachers.</span>
        </div>
      )}

      {showVideos && (
        <div style={{ marginBottom: 26 }}>
          <div className="lr-section-title"><Icon name="video" size={17} /> Videos</div>
          <div className="lr-reels">
            {videoResources.map(resource => (
              <div key={resource._id} className="lr-reel">
                <video ref={el => videoRefs.current[resource._id] = el} src={assetUrl(resource.filePath)} muted playsInline />
                <div className="lr-reel-overlay">
                  <div className="lr-reel-user">@{resource.uploaderName || 'uploader'}</div>
                  <div className="lr-reel-title">{resource.title}</div>
                  {resource.description && <div className="lr-reel-title" style={{ color: 'var(--text-muted)' }}>{resource.description}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {otherResources.length > 0 && (
        <div>
          {activeCategory === '#videos' ? null : (
            <div className="lr-section-title">
              <Icon name="layers" size={17} />
              {activeCategory === 'all' ? 'Resources' : CATEGORIES.find(c => c.key === activeCategory)?.label || 'Resources'}
            </div>
          )}
          <div className="lr-grid">
            {otherResources.map(resource => (
              <ResourceCard key={resource._id} resource={resource} session={session} onCount={handleCount} onComment={handleCommentCount} onDelete={deleteResource} />
            ))}
          </div>
        </div>
      )}

      {filtered.length === 0 && (
        <div className="lr-empty">
          <span className="lr-empty-ico"><Icon name="layers" size={26} /></span>
          <div className="lr-empty-title">No resources yet</div>
          <div className="lr-empty-hint">Nothing has been shared in this category. Try another filter, or share your own material.</div>
        </div>
      )}

      <Modal
        open={showUpload}
        onClose={() => setShowUpload(false)}
        title="Share a Resource"
        maxWidth={440}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="lb">Title *</label>
            <input placeholder="e.g. Grade 8 Mathematics Book" value={uploadForm.title} onChange={e => setUploadForm({ ...uploadForm, title: e.target.value })} />
          </div>
          <div>
            <label className="lb">Source (name of the source) *</label>
            <input placeholder="e.g. National Exam 2016, Textbook Unit 3" value={uploadForm.sourceName} onChange={e => setUploadForm({ ...uploadForm, sourceName: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <div style={{ flex: 1 }}>
              <label className="lb">Subject</label>
              <select value={uploadForm.subjectId} onChange={e => setUploadForm({ ...uploadForm, subjectId: e.target.value })}>
                <option value="">Not specified</option>
                {subjects.map(s => <option key={s._id} value={s._id}>{s.name}{s.gradeLevel ? ` (Grade ${s.gradeLevel})` : ''}</option>)}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label className="lb">Grade level</label>
              <select value={uploadForm.gradeLevel} onChange={e => setUploadForm({ ...uploadForm, gradeLevel: e.target.value })}>
                <option value="">Not specified</option>
                {GRADES.map(g => <option key={g} value={String(g)}>Grade {g}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="lb">Choose File * <span className="text-muted" style={{ fontWeight: 400 }}>— file type is detected automatically</span></label>
            <input
              type="file"
              onChange={(e) => setChosenFile(e.target.files[0] || null)}
              style={{ padding: 8 }}
            />
            {chosenFile && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                {chosenFile.name} • {(chosenFile.size / 1024 / 1024).toFixed(2)} MB
              </div>
            )}
          </div>
          <div>
            <label className="lb">Thumbnail / Cover (optional)</label>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => setThumbFile(e.target.files[0] || null)}
              style={{ padding: 8 }}
            />
            {thumbFile && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>{thumbFile.name}</div>}
          </div>
          <textarea placeholder="Description (optional)" value={uploadForm.description} onChange={e => setUploadForm({ ...uploadForm, description: e.target.value })} rows={3} />
          <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Resources will be reviewed by your teachers before being published.</p>
          <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowUpload(false)}>Cancel</button>
            <button className="btn btn-primary btn-sm" onClick={submitUpload} disabled={uploading || !uploadForm.title.trim()}>{uploading ? 'Submitting...' : 'Submit for Review'}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default function Learning() {
  return (
  <LearningContent />
);
}
