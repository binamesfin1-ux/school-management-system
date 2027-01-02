import React, { useState, useEffect, useMemo } from 'react';
import api, { assetUrl } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useCall } from '../../components/CallSystem';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { Avatar, ReactionBar, StaffBadge, relTime, fmtDateTime } from '../../components/discussion/shared';
import '../pages.css';

const COMMENTS_PREVIEW = 2;
const SORTS = [
  { key: 'newest', label: 'Newest first' },
  { key: 'active', label: 'Most discussed' },
  { key: 'top', label: 'Most reactions' },
];

export default function Discussion() {
  const { session } = useAuth();
  const call = useCall();

  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showComposer, setShowComposer] = useState(false);
  const [form, setForm] = useState({ title: '', body: '' });
  const [commentDrafts, setCommentDrafts] = useState({});
  const [expanded, setExpanded] = useState(() => new Set());
  const [editingPost, setEditingPost] = useState(null);
  const [editingComment, setEditingComment] = useState(null);
  const [members, setMembers] = useState([]);
  const [showCallPicker, setShowCallPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [filter, setFilter] = useState('all');

  const myName = `${session.first_name || ''} ${session.last_name || ''}`.trim() || session.student_id;

  const load = async () => {
    try {
      const res = await api.get('/discussion');
      setPosts(res.data.posts || []);
      setError('');
    } catch (e) {
      // Swallowing this made a 401/403/500 look exactly like an empty feed,
      // which is why the page appeared to "show nothing" with no explanation.
      setPosts([]);
      setError(e.response?.data?.error
        || (e.response?.status === 403 ? 'Your account cannot access the community board right now.'
          : e.response?.status === 401 ? 'Your session expired. Please sign in again.'
            : 'Could not load discussions. Please try again.'));
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
    const poll = () => api.get('/discussion/members', { silent: true }).then(r => setMembers(r.data.members || [])).catch(() => {});
    poll();
    const iv = setInterval(poll, 20000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    setMembers(prev => (call.callMembers?.length ? call.callMembers : prev));
  }, [call.callMembers]);

  // ---------- derived feed ----------
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = posts.filter(p => {
      if (filter === 'pinned' && !p.pinned) return false;
      if (filter === 'staff' && p.authorType !== 'admin') return false;
      if (filter === 'mine' && !(p.authorType === 'student' && p.authorId === session.student_id)) return false;
      if (filter === 'unanswered' && (p.comments || []).length > 0) return false;
      if (q) {
        const hay = `${p.title || ''} ${p.body || ''} ${p.authorName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const score = (p) => (p.reactions?.total || 0);
    list = [...list].sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      if (sort === 'active') return (b.comments?.length || 0) - (a.comments?.length || 0);
      if (sort === 'top') return score(b) - score(a);
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
    return list;
  }, [posts, search, sort, filter, session.student_id]);

  const stats = useMemo(() => {
    const comments = posts.reduce((n, p) => n + (p.comments?.length || 0), 0);
    const mine = posts.filter(p => p.authorType === 'student' && p.authorId === session.student_id).length;
    return { posts: posts.length, comments, mine, online: members.length };
  }, [posts, members, session.student_id]);

  const chips = [
    { key: 'all', label: 'All', count: posts.length },
    { key: 'staff', label: 'Announcements', count: posts.filter(p => p.authorType === 'admin').length },
    { key: 'mine', label: 'My posts', count: stats.mine },
    { key: 'unanswered', label: 'Unanswered', count: posts.filter(p => (p.comments || []).length === 0).length },
  ];
  if (posts.some(p => p.pinned)) {
    chips.splice(1, 0, { key: 'pinned', label: 'Pinned', count: posts.filter(p => p.pinned).length });
  }

  // ---------- actions ----------
  const createPost = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) { setNotice('Title is required.'); return; }
    try {
      await api.post('/discussion', { title: form.title, body: form.body });
      setForm({ title: '', body: '' });
      setShowComposer(false);
      setNotice('');
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to post.');
    }
  };

  const savePostEdit = async () => {
    if (!editingPost) return;
    if (!editingPost.title.trim()) { setNotice('Title is required.'); return; }
    try {
      const res = await api.put(`/discussion/${editingPost.id}`, { title: editingPost.title, body: editingPost.body });
      setPosts(prev => prev.map(p => (p._id === editingPost.id ? { ...p, ...res.data.post } : p)));
      setEditingPost(null);
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to save changes.');
    }
  };

  const saveCommentEdit = async () => {
    if (!editingComment) return;
    if (!editingComment.body.trim()) return;
    try {
      const res = await api.put(`/discussion/comments/${editingComment.id}`, { body: editingComment.body });
      setPosts(prev => prev.map(p => ({
        ...p,
        comments: (p.comments || []).map(c => (c._id === editingComment.id ? { ...c, ...res.data.comment } : c))
      })));
      setEditingComment(null);
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to save changes.');
    }
  };

  const addComment = async (postId) => {
    const text = (commentDrafts[postId] || '').trim();
    if (!text) return;
    try {
      await api.post(`/discussion/${postId}/comments`, { body: text });
      setCommentDrafts(prev => ({ ...prev, [postId]: '' }));
      setExpanded(prev => new Set(prev).add(postId));
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to comment.');
    }
  };

  const reactToPost = async (postId, kind) => {
    try {
      const res = await api.post(`/discussion/${postId}/reactions`, { kind });
      setPosts(prev => prev.map(p => (p._id === postId ? { ...p, reactions: res.data.reactions } : p)));
    } catch (err) {
      setNotice(err.response?.data?.error || 'Could not update reaction.');
    }
  };

  const reactToComment = async (cid, kind) => {
    try {
      const res = await api.post(`/discussion/comments/${cid}/reactions`, { kind });
      setPosts(prev => prev.map(p => ({
        ...p,
        comments: (p.comments || []).map(c => (c._id === cid ? { ...c, reactions: res.data.reactions } : c))
      })));
    } catch (err) {
      setNotice(err.response?.data?.error || 'Could not update reaction.');
    }
  };

  const reportPost = async (postId) => {
    if (!window.confirm('Report this post to moderators?')) return;
    try {
      await api.post(`/discussion/${postId}/report`);
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Could not report this post.');
    }
  };

  const reportComment = async (cid) => {
    if (!window.confirm('Report this comment to moderators?')) return;
    try {
      await api.post(`/discussion/comments/${cid}/report`);
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Could not report this comment.');
    }
  };

  const deletePost = async (postId) => {
    if (!window.confirm('Delete this post? This also removes its comments.')) return;
    try {
      await api.delete(`/discussion/${postId}`);
      load();
    } catch {
      setNotice('Only your own posts can be deleted.');
    }
  };

  const deleteComment = async (cid) => {
    if (!window.confirm('Delete this comment?')) return;
    try {
      await api.delete(`/discussion/comments/${cid}`);
      load();
    } catch {
      setNotice('Only your own comments can be deleted.');
    }
  };

  const startCall = (member) => {
    call.setIdentity(session.student_id, 'student');
    call.startOutgoing({ ...member, callerName: `${session.first_name} ${session.last_name}` });
    setShowCallPicker(false);
  };

  const isOwnPost = (p) => p.authorType === 'student' && p.authorId === session.student_id;
  const isOwnComment = (c) => c.authorType === 'student' && c.authorId === session.student_id;
  const toggleExpanded = (postId) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(postId)) next.delete(postId); else next.add(postId);
    return next;
  });

  if (loading) {
    return (
      <div className="page fade-in dc-page">
        <div className="dc-skeleton">
          <div className="dc-skel-card" />
          <div className="dc-skel-card" />
          <div className="dc-skel-card" />
        </div>
      </div>
    );
  }

  const otherMembers = members.filter(m => !(m.userType === 'student' && m.userId === session.student_id));

  return (
    <div className="page fade-in dc-page">
      <header className="dc-hero">
        <div className="dc-hero-main">
          <span className="dc-hero-icon"><Icon name="comment" size={24} /></span>
          <div>
            <div className="dc-hero-kicker">Community</div>
            <h2 className="dc-hero-title">Discussion Center</h2>
            <p className="dc-hero-sub">Ask questions, share ideas and talk with everyone at your school.</p>
          </div>
        </div>
        <div className="dc-hero-actions">
          <button className="btn btn-outline btn-sm" onClick={() => setShowCallPicker(true)}>
            <Icon name="phone" size={15} /> Start a Call
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowComposer(v => !v)}>
            <Icon name={showComposer ? 'x' : 'plus'} size={15} /> {showComposer ? 'Close' : 'New Post'}
          </button>
        </div>
      </header>

      <div className="dc-stats">
        <div className="dc-stat"><div className="dc-stat-value">{stats.posts}</div><div className="dc-stat-label">Discussions</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{stats.comments}</div><div className="dc-stat-label">Comments</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{stats.mine}</div><div className="dc-stat-label">Your posts</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{stats.online}</div><div className="dc-stat-label">Online now</div></div>
      </div>

      {showComposer && (
        <form className="dc-composer" onSubmit={createPost}>
          <div className="dc-composer-head">
            <Avatar name={myName} size={38} />
            <div>
              <div className="dc-composer-title">Start a new discussion</div>
              <div className="dc-composer-hint">Be clear and kind — everyone at your school can read this.</div>
            </div>
          </div>
          <div className="dc-composer-body">
            <input
              placeholder="Title" value={form.title} maxLength={200} autoFocus
              onChange={e => setForm({ ...form, title: e.target.value })}
            />
            <textarea
              placeholder="What would you like to discuss? (optional)" value={form.body} rows={4} maxLength={5000}
              onChange={e => setForm({ ...form, body: e.target.value })}
            />
            {notice && <div className="error-text">{notice}</div>}
            <div className="dc-composer-foot">
              <span />
              <div className="flex gap-2">
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => { setShowComposer(false); setForm({ title: '', body: '' }); }}>Cancel</button>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="send" size={15} /> Post</button>
              </div>
            </div>
          </div>
        </form>
      )}

      {notice && !showComposer && (
        <div className="alert alert-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span style={{ flex: 1 }}>{notice}</span>
          <button className="dc-link-btn" onClick={() => setNotice('')}>Dismiss</button>
        </div>
      )}

      {posts.length > 0 && (
        <>
          <div className="dc-toolbar">
            <label className="dc-search">
              <Icon name="search" size={16} />
              <input placeholder="Search discussions…" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
            <select className="dc-sort" value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort discussions">
              {SORTS.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <div className="dc-chips">
            {chips.map(c => (
              <button key={c.key} className={`dc-chip${filter === c.key ? ' is-active' : ''}`} onClick={() => setFilter(c.key)}>
                {c.label}<span className="dc-chip-count">{c.count}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {error ? (
        <div className="dc-state is-error">
          <span className="dc-state-icon"><Icon name="alertCircle" size={26} /></span>
          <div className="dc-state-title">Something went wrong</div>
          <div className="dc-state-hint">{error}</div>
          <button className="btn btn-outline btn-sm" onClick={() => { setError(''); load(); }}>Retry</button>
        </div>
      ) : posts.length === 0 ? (
        <div className="dc-state">
          <span className="dc-state-icon"><Icon name="comment" size={26} /></span>
          <div className="dc-state-title">No discussions yet</div>
          <div className="dc-state-hint">Be the first to start a conversation with your school community.</div>
          <button className="btn btn-primary btn-sm" onClick={() => setShowComposer(true)}>Start a discussion</button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="dc-state">
          <span className="dc-state-icon"><Icon name="search" size={26} /></span>
          <div className="dc-state-title">No matches</div>
          <div className="dc-state-hint">No discussions match your search or filter.</div>
          <button className="btn btn-outline btn-sm" onClick={() => { setSearch(''); setFilter('all'); }}>Clear filters</button>
        </div>
      ) : (
        <div className="dc-list">
          {filtered.map(p => (
            <PostCard
              key={p._id}
              post={p}
              me={myName}
              expanded={expanded.has(p._id)}
              onToggleExpanded={() => toggleExpanded(p._id)}
              draft={commentDrafts[p._id] || ''}
              onDraft={v => setCommentDrafts(prev => ({ ...prev, [p._id]: v }))}
              onComment={() => addComment(p._id)}
              onEditPost={() => setEditingPost({ id: p._id, title: p.title, body: p.body || '' })}
              editingPost={editingPost && editingPost.id === p._id ? editingPost : null}
              onEditPostChange={setEditingPost}
              onSavePostEdit={savePostEdit}
              onCancelPostEdit={() => setEditingPost(null)}
              onDeletePost={() => deletePost(p._id)}
              onReportPost={() => reportPost(p._id)}
              onReactPost={kind => reactToPost(p._id, kind)}
              onReactComment={reactToComment}
              onReportComment={reportComment}
              onDeleteComment={deleteComment}
              onEditComment={setEditingComment}
              editingComment={editingComment}
              onSaveCommentEdit={saveCommentEdit}
              onCancelCommentEdit={() => setEditingComment(null)}
              isOwnPost={isOwnPost}
              isOwnComment={isOwnComment}
            />
          ))}
        </div>
      )}

      {showCallPicker && (
        <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1500, padding: '32px 16px', overflowY: 'auto' }} onClick={() => setShowCallPicker(false)}>
          <div className="glass" style={{ width: 380, maxWidth: '100%', margin: 'auto', padding: 20, borderRadius: 14 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'IBM Plex Sans', marginBottom: 12 }}>Call a Member</h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Audio &amp; video chat with an online member. Calls are peer-to-peer and private.
            </p>
            {otherMembers.length === 0 ? (
              <div className="empty">No other members are online right now.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
                {otherMembers.map(m => (
                  <button key={`${m.userType}-${m.userId}`} onClick={() => startCall(m)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, background: 'rgba(255,255,255,.05)', border: '1px solid rgba(255,255,255,.1)', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}>
                    <Avatar name={m.name} image={m.profileImage} size={34} staff={m.userType === 'admin'} />
                    <span style={{ flex: 1 }}>
                      <span style={{ fontWeight: 600, display: 'block' }}>{m.name}</span>
                      <span style={{ fontSize: 11, color: 'var(--accent)' }}>● Online {m.role ? '(Teacher/Admin)' : ''}</span>
                    </span>
                    <Icon name="phone" size={16} />
                  </button>
                ))}
              </div>
            )}
            <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowCallPicker(false)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PostCard({
  post, me, expanded, onToggleExpanded, draft, onDraft, onComment,
  editingPost, onEditPostChange, onSavePostEdit, onCancelPostEdit,
  onEditPost, onDeletePost, onReportPost, onReactPost,
  onReactComment, onReportComment, onDeleteComment, onEditComment,
  editingComment, onSaveCommentEdit, onCancelCommentEdit,
  isOwnPost, isOwnComment,
}) {
  const comments = post.comments || [];
  const visible = expanded ? comments : comments.slice(-COMMENTS_PREVIEW);
  const hiddenCount = comments.length - visible.length;
  const staff = post.authorType === 'admin';
  const own = isOwnPost(post);

  return (
    <article className={`dc-post${post.pinned ? ' is-pinned' : ''}`}>
      {post.pinned && (
        <div className="dc-pin-flag"><Icon name="star" size={13} /> Pinned by staff</div>
      )}
      <header className="dc-post-head">
        <Avatar name={post.authorName} image={post.authorImage} staff={staff} />
        <div className="dc-post-who">
          <div className="dc-post-name">
            {post.authorName}
            {staff && <StaffBadge />}
          </div>
          <div className="dc-post-meta">
            <span title={fmtDateTime(post.createdAt)}>{relTime(post.createdAt)}</span>
            {post.editedAt && <><span className="dc-dot" /><span className="dc-edited">edited</span></>}
            {comments.length > 0 && <><span className="dc-dot" /><span>{comments.length} comment{comments.length === 1 ? '' : 's'}</span></>}
          </div>
        </div>
        <RowMenu
          title="Post actions"
          items={[
            own && { label: 'Edit', key: 'edit', onClick: onEditPost },
            own && { label: 'Delete', key: 'delete', danger: true, onClick: onDeletePost },
            !own && { label: 'Report', key: 'report', onClick: onReportPost },
          ]}
        />
      </header>

      {editingPost ? (
        <div className="dc-edit">
          <input value={editingPost.title} maxLength={200} onChange={e => onEditPostChange({ ...editingPost, title: e.target.value })} />
          <textarea value={editingPost.body} rows={3} maxLength={5000} onChange={e => onEditPostChange({ ...editingPost, body: e.target.value })} />
          <div className="dc-edit-actions">
            <button className="btn btn-ghost btn-sm" onClick={onCancelPostEdit}>Cancel</button>
            <button className="btn btn-primary btn-sm" onClick={onSavePostEdit}>Save changes</button>
          </div>
        </div>
      ) : (
        <>
          <h3 className="dc-post-title">{post.title}</h3>
          {post.body && <p className="dc-post-body">{post.body}</p>}
          {post.mediaUrl && <img className="dc-post-media" src={assetUrl(post.mediaUrl)} alt="attached" />}
        </>
      )}

      <ReactionBar reactions={post.reactions} onToggle={onReactPost} />

      <div className="dc-comments">
        {hiddenCount > 0 && (
          <button className="dc-show-more" onClick={onToggleExpanded}>Show {hiddenCount} earlier comment{hiddenCount === 1 ? '' : 's'}</button>
        )}
        {expanded && comments.length > COMMENTS_PREVIEW && (
          <button className="dc-show-more" onClick={onToggleExpanded}>Hide earlier comments</button>
        )}
        {visible.map(c => {
          const cStaff = c.authorType === 'admin';
          const cOwn = isOwnComment(c);
          const cEditing = editingComment && editingComment.id === c._id;
          return (
            <div className="dc-comment" key={c._id}>
              <Avatar name={c.authorName} image={c.authorImage} size={30} staff={cStaff} />
              <div className="dc-comment-main">
                <div className="dc-comment-bubble">
                  <div className="dc-comment-name">
                    {c.authorName}
                    {cStaff && <StaffBadge />}
                    <span className="dc-comment-time" title={fmtDateTime(c.createdAt)}>{relTime(c.createdAt)}</span>
                    {c.editedAt && <span className="dc-comment-time dc-edited">edited</span>}
                  </div>
                  {cEditing ? (
                    <div className="dc-edit">
                      <textarea value={editingComment.body} rows={2} maxLength={2000} onChange={e => onEditComment({ ...editingComment, body: e.target.value })} />
                      <div className="dc-edit-actions">
                        <button className="btn btn-ghost btn-sm" onClick={onCancelCommentEdit}>Cancel</button>
                        <button className="btn btn-primary btn-sm" onClick={onSaveCommentEdit}>Save</button>
                      </div>
                    </div>
                  ) : (
                    <div className="dc-comment-body">{c.body}</div>
                  )}
                </div>
                {!cEditing && (
                  <div className="dc-comment-actions">
                    <ReactionBar reactions={c.reactions} onToggle={kind => onReactComment(c._id, kind)} />
                    {cOwn && <button className="dc-link-btn" onClick={() => onEditComment({ id: c._id, body: c.body })}>Edit</button>}
                    {cOwn
                      ? <button className="dc-link-btn is-danger" onClick={() => onDeleteComment(c._id)}>Delete</button>
                      : <button className="dc-link-btn" onClick={() => onReportComment(c._id)}>Report</button>}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        <div className="dc-reply">
          <Avatar name={me} size={30} />
          <div className="dc-reply-input">
            <textarea
              placeholder="Write a comment…" value={draft} maxLength={2000} rows={1}
              onChange={e => onDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onComment(); } }}
            />
            <button className="btn btn-primary btn-sm" onClick={onComment} disabled={!draft.trim()}><Icon name="send" size={15} /></button>
          </div>
        </div>
      </div>
    </article>
  );
}
