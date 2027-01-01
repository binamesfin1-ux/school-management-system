import React, { useState, useEffect, useMemo } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { Avatar, ReactionBar, ReactionSummary, relTime, fmtDateTime } from '../../components/discussion/shared';
import '../pages.css';

export default function DiscussionModeration() {
  const [posts, setPosts] = useState([]);
  const [hiddenComments, setHiddenComments] = useState([]);
  const [users, setUsers] = useState([]);
  const [feed, setFeed] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('feed');
  const [msg, setMsg] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({ title: '', body: '' });
  const [commentDrafts, setCommentDrafts] = useState({});
  const [err, setErr] = useState('');

  const load = async () => {
    try {
      const [r, u, f] = await Promise.all([
        api.get('/discussion/admin/review'),
        api.get('/discussion/admin/users'),
        api.get('/discussion/admin/feed'),
      ]);
      setPosts(r.data.posts || []);
      setHiddenComments(r.data.hiddenComments || []);
      setUsers(u.data.users || []);
      setFeed(f.data.posts || []);
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not load the moderation workspace.');
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const counts = useMemo(() => ({
    feed: feed.length,
    reported: posts.filter(p => p.status === 'reported').length,
    hidden: posts.filter(p => p.status === 'hidden').length,
    active: posts.filter(p => p.status === 'active').length,
    comments: hiddenComments.length,
    users: users.length,
  }), [feed, posts, hiddenComments, users]);

  // ---------- reactions (staff) ----------
  const applyPostReactions = (id, reactions) => {
    setFeed(prev => prev.map(p => (p._id === id ? { ...p, reactions } : p)));
    setPosts(prev => prev.map(p => (p._id === id ? { ...p, reactions } : p)));
  };
  const applyCommentReactions = (cid, reactions) => {
    setFeed(prev => prev.map(p => ({ ...p, comments: (p.comments || []).map(c => (c._id === cid ? { ...c, reactions } : c)) })));
    setHiddenComments(prev => prev.map(c => (c._id === cid ? { ...c, reactions } : c)));
  };
  const reactToPost = async (id, kind) => {
    try {
      const res = await api.post(`/discussion/admin/${id}/reactions`, { kind });
      applyPostReactions(id, res.data.reactions);
    } catch (e) { setMsg(e.response?.data?.error || 'Could not update reaction.'); }
  };
  const reactToComment = async (cid, kind) => {
    try {
      const res = await api.post(`/discussion/admin/comment/${cid}/reactions`, { kind });
      applyCommentReactions(cid, res.data.reactions);
    } catch (e) { setMsg(e.response?.data?.error || 'Could not update reaction.'); }
  };

  // ---------- authoring ----------
  const createTopic = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) { setErr('Title is required.'); return; }
    try {
      await api.post('/discussion/admin/posts', { title: form.title, body: form.body });
      setForm({ title: '', body: '' });
      setShowNew(false);
      setErr('');
      setMsg('Discussion topic created.');
      load();
    } catch (er) { setErr(er.response?.data?.error || 'Failed to create topic.'); }
  };

  const reply = async (postId) => {
    const text = (commentDrafts[postId] || '').trim();
    if (!text) return;
    try {
      await api.post(`/discussion/admin/posts/${postId}/comments`, { body: text });
      setCommentDrafts(prev => ({ ...prev, [postId]: '' }));
      load();
    } catch (er) { setMsg(er.response?.data?.error || 'Failed to reply.'); }
  };

  // ---------- moderation ----------
  const moderate = async (id, action, isComment = false) => {
    try {
      await api.post(isComment ? `/discussion/admin/comment/${id}` : `/discussion/admin/${id}`, { action });
      setMsg(`Post ${action === 'hidden' ? 'hidden' : action === 'active' ? 'restored' : 'removed'}.`);
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Action failed.');
    }
  };

  const togglePin = async (post, pinned) => {
    try {
      await api.post(`/discussion/admin/${post._id}/pin`, { pinned });
      setMsg(pinned ? 'Topic pinned as an announcement.' : 'Topic unpinned.');
      load();
    } catch (e) { setMsg(e.response?.data?.error || 'Could not update pin.'); }
  };

  const setUserStatus = async (studentId, status) => {
    const reason = status === 'normal' ? '' : window.prompt(`Reason for ${status}:`) || '';
    if (status !== 'normal' && !reason) return;
    try {
      await api.post(`/discussion/admin/user/${studentId}`, { status, reason });
      setMsg(`User ${studentId}: ${status}.`);
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Action failed.');
    }
  };

  if (loading) {
    return (
      <div className="page fade-in dc-page">
        <div className="dc-skeleton">
          <div className="dc-skel-card" />
          <div className="dc-skel-card" />
        </div>
      </div>
    );
  }

  const reportedPosts = posts.filter(p => p.status === 'reported');
  const hiddenPosts = posts.filter(p => p.status === 'hidden');
  const activePosts = posts.filter(p => p.status === 'active');

  const tabs = [
    { key: 'feed', label: 'Feed', count: counts.feed },
    { key: 'reported', label: 'Reported', count: counts.reported },
    { key: 'hidden', label: 'Hidden', count: counts.hidden },
    { key: 'active', label: 'Active', count: counts.active },
    { key: 'comments', label: 'Comments', count: counts.comments },
    { key: 'users', label: 'Users', count: counts.users },
  ];

  const modItems = (p, moderate) => [
    p.pinned
      ? { label: 'Unpin topic', key: 'unpin', onClick: () => togglePin(p, false) }
      : { label: 'Pin as announcement', key: 'pin', onClick: () => togglePin(p, true) },
    p.status !== 'active' && { label: 'Restore', key: 'restore', onClick: () => moderate(p._id, 'active') },
    p.status !== 'hidden' && { label: 'Hide', key: 'hide', onClick: () => moderate(p._id, 'hidden') },
    { label: 'Remove', key: 'remove', danger: true, onClick: () => moderate(p._id, 'removed') },
  ];

  return (
    <div className="page fade-in dc-page">
      <header className="dc-hero">
        <div className="dc-hero-main">
          <span className="dc-hero-icon"><Icon name="shield" size={24} /></span>
          <div>
            <div className="dc-hero-kicker">Moderation</div>
            <h2 className="dc-hero-title">Discussion Center</h2>
            <p className="dc-hero-sub">Review reports, guide the conversation and manage who can take part.</p>
          </div>
        </div>
        <div className="dc-hero-actions">
          <button className="btn btn-outline btn-sm" onClick={load}><Icon name="refresh" size={15} /> Refresh</button>
          <button className="btn btn-primary btn-sm" onClick={() => { setTab('feed'); setShowNew(true); }}>
            <Icon name="plus" size={15} /> New Topic
          </button>
        </div>
      </header>

      {msg && (
        <div className="alert alert-info" role="status">
          <Icon name="checkCircle" size={16} /><span>{msg}</span>
        </div>
      )}

      <div className="dc-stats">
        <div className="dc-stat"><div className="dc-stat-value">{counts.active}</div><div className="dc-stat-label">Active</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{counts.reported}</div><div className="dc-stat-label">Reported</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{counts.hidden}</div><div className="dc-stat-label">Hidden</div></div>
        <div className="dc-stat"><div className="dc-stat-value">{counts.users}</div><div className="dc-stat-label">Members</div></div>
      </div>

      <div className="dc-chips">
        {tabs.map(t => (
          <button key={t.key} className={`dc-chip${tab === t.key ? ' is-active' : ''}`} onClick={() => setTab(t.key)}>
            {t.label}<span className="dc-chip-count">{t.count}</span>
          </button>
        ))}
      </div>

      {tab === 'feed' && (
        <>
          <div className="dc-composer">
            <div className="dc-composer-head">
              <div>
                <div className="dc-composer-title">Discussion feed</div>
                <div className="dc-composer-hint">Create topics and reply to students. Pinned topics appear first for everyone.</div>
              </div>
              <button className="btn btn-outline btn-sm" onClick={() => setShowNew(v => !v)}>
                <Icon name={showNew ? 'x' : 'plus'} size={15} /> {showNew ? 'Close' : 'New Topic'}
              </button>
            </div>
            {showNew && (
              <form className="dc-composer-body" onSubmit={createTopic} style={{ marginTop: 12 }}>
                <input placeholder="Topic title" value={form.title} maxLength={200} autoFocus onChange={e => setForm({ ...form, title: e.target.value })} />
                <textarea placeholder="Describe the topic (optional)" value={form.body} rows={3} maxLength={5000} onChange={e => setForm({ ...form, body: e.target.value })} />
                {err && <div className="error-text">{err}</div>}
                <div className="dc-composer-foot">
                  <span />
                  <div className="flex gap-2">
                    <button className="btn btn-ghost btn-sm" type="button" onClick={() => setShowNew(false)}>Cancel</button>
                    <button className="btn btn-primary btn-sm" type="submit">Post Topic</button>
                  </div>
                </div>
              </form>
            )}
          </div>

          {feed.length === 0 ? (
            <div className="dc-state">
              <span className="dc-state-icon"><Icon name="comment" size={26} /></span>
              <div className="dc-state-title">No discussions yet</div>
              <div className="dc-state-hint">Create the first topic to get the conversation started.</div>
            </div>
          ) : (
            <div className="dc-list">
              {feed.map(p => (
                <article key={p._id} className={`dc-post${p.pinned ? ' is-pinned' : ''}${p.status === 'reported' ? ' is-reported' : ''}${p.status === 'hidden' ? ' is-hidden' : ''}`}>
                  {p.pinned && <div className="dc-pin-flag"><Icon name="star" size={13} /> Pinned announcement</div>}
                  <header className="dc-post-head">
                    <Avatar name={p.authorName} image={p.authorImage} staff={p.authorType === 'admin'} />
                    <div className="dc-post-who">
                      <div className="dc-post-name">
                        {p.authorName}
                        {p.authorType === 'admin' && <span className="dc-staff">Staff</span>}
                      </div>
                      <div className="dc-post-meta">
                        <span title={fmtDateTime(p.createdAt)}>{relTime(p.createdAt)}</span>
                        <span className="dc-dot" /><span>{p.status}</span>
                        {p.reportCount > 0 && <><span className="dc-dot" /><span style={{ color: 'var(--danger)' }}>{p.reportCount} reports</span></>}
                      </div>
                    </div>
                    <RowMenu title="Topic actions" items={modItems(p, moderate)} />
                  </header>
                  <h3 className="dc-post-title">{p.title}</h3>
                  {p.body && <p className="dc-post-body">{p.body}</p>}

                  <ReactionBar reactions={p.reactions} onToggle={kind => reactToPost(p._id, kind)} />

                  <div className="dc-comments">
                    {(p.comments || []).map(c => (
                      <div className="dc-comment" key={c._id}>
                        <Avatar name={c.authorName} image={c.authorImage} size={30} staff={c.authorType === 'admin'} />
                        <div className="dc-comment-main">
                          <div className="dc-comment-bubble">
                            <div className="dc-comment-name">
                              {c.authorName}
                              {c.authorType === 'admin' && <span className="dc-staff">Staff</span>}
                              <span className="dc-comment-time" title={fmtDateTime(c.createdAt)}>{relTime(c.createdAt)}</span>
                            </div>
                            <div className="dc-comment-body">{c.body}</div>
                          </div>
                          <div className="dc-comment-actions">
                            <ReactionBar reactions={c.reactions} onToggle={kind => reactToComment(c._id, kind)} />
                            <RowMenu title="Comment actions" align="left" items={[
                              c.status !== 'active' && { label: 'Restore', key: 'cr', onClick: () => moderate(c._id, 'active', true) },
                              c.status !== 'hidden' && { label: 'Hide', key: 'ch', onClick: () => moderate(c._id, 'hidden', true) },
                              { label: 'Remove', key: 'crm', danger: true, onClick: () => moderate(c._id, 'removed', true) },
                            ]} />
                          </div>
                        </div>
                      </div>
                    ))}
                    <div className="dc-reply">
                      <div className="dc-reply-input">
                        <textarea placeholder="Reply to this topic…" maxLength={2000} rows={1}
                          value={commentDrafts[p._id] || ''}
                          onChange={e => setCommentDrafts(prev => ({ ...prev, [p._id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reply(p._id); } }} />
                        <button className="btn btn-primary btn-sm" onClick={() => reply(p._id)} disabled={!(commentDrafts[p._id] || '').trim()}>
                          <Icon name="send" size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'reported' && (
        <ModerationList
          title="Reported posts" empty="No reported posts. Nice and calm."
          items={reportedPosts} moderate={moderate} modItems={modItems}
        />
      )}

      {tab === 'hidden' && (
        <ModerationList
          title="Hidden posts" empty="Nothing is hidden."
          items={hiddenPosts} moderate={moderate} modItems={modItems}
        />
      )}

      {tab === 'active' && (
        <ModerationList
          title="Active posts" empty="No active posts."
          items={activePosts} moderate={moderate} modItems={modItems}
          showPin
        />
      )}

      {tab === 'comments' && (
        <div className="dc-list">
          {hiddenComments.length === 0 ? (
            <div className="dc-state">
              <span className="dc-state-icon"><Icon name="checkCircle" size={26} /></span>
              <div className="dc-state-title">No flagged comments</div>
              <div className="dc-state-hint">Reported or hidden comments will appear here.</div>
            </div>
          ) : hiddenComments.map(c => (
            <article className="dc-post" key={c._id}>
              <header className="dc-post-head">
                <Avatar name={c.authorName} image={c.authorImage} staff={c.authorType === 'admin'} />
                <div className="dc-post-who">
                  <div className="dc-post-name">
                    {c.authorName}
                    {c.authorType === 'admin' && <span className="dc-staff">Staff</span>}
                  </div>
                  <div className="dc-post-meta">
                    <span title={fmtDateTime(c.createdAt)}>{relTime(c.createdAt)}</span>
                    <span className="dc-dot" /><span>{c.status}</span>
                    {c.reportCount > 0 && <><span className="dc-dot" /><span style={{ color: 'var(--danger)' }}>{c.reportCount} reports</span></>}
                  </div>
                </div>
                <RowMenu title="Comment actions" items={[
                  c.status !== 'active' && { label: 'Restore', key: 'r', onClick: () => moderate(c._id, 'active', true) },
                  c.status !== 'hidden' && { label: 'Hide', key: 'h', onClick: () => moderate(c._id, 'hidden', true) },
                  { label: 'Remove', key: 'rm', danger: true, onClick: () => moderate(c._id, 'removed', true) },
                ]} />
              </header>
              <p className="dc-post-body" style={{ marginTop: 8 }}>{c.body}</p>
              <ReactionSummary reactions={c.reactions} />
            </article>
          ))}
        </div>
      )}

      {tab === 'users' && (
        <div className="dc-list">
          <div className="dc-composer-hint" style={{ marginBottom: 4 }}>
            Suspended students cannot post or comment until restored; banned students are blocked permanently.
          </div>
          {users.length === 0 ? (
            <div className="dc-state"><div className="dc-state-title">No students</div></div>
          ) : users.map(u => (
            <div key={u.studentId} className="dc-user-row">
              <span className={`dc-online-dot${u.online ? ' is-online' : ''}`} title={u.online ? 'Online' : 'Offline'} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {u.name} <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>({u.studentId})</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Grade {u.grade}{u.section ? '-' + u.section : ''}</div>
              </div>
              {u.reason && <span style={{ fontSize: 11, color: 'var(--text-faint)', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={u.reason}>{u.reason}</span>}
              <span className={`dc-user-status is-${u.status}`}>{u.status === 'normal' ? 'Active' : u.status === 'suspended' ? 'Suspended' : 'Banned'}</span>
              <RowMenu
                title="Member actions"
                items={[
                  u.status !== 'normal' && { label: 'Restore access', key: 'restore', onClick: () => setUserStatus(u.studentId, 'normal') },
                  u.status !== 'suspended' && { label: 'Suspend', key: 'suspend', onClick: () => setUserStatus(u.studentId, 'suspended') },
                  u.status !== 'banned' && { label: 'Ban permanently', key: 'ban', danger: true, onClick: () => setUserStatus(u.studentId, 'banned') },
                ]}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ModerationList({ title, empty, items, moderate, modItems, showPin = false }) {
  if (!items.length) {
    return (
      <div className="dc-state">
        <span className="dc-state-icon"><Icon name="checkCircle" size={26} /></span>
        <div className="dc-state-title">{title}</div>
        <div className="dc-state-hint">{empty}</div>
      </div>
    );
  }
  return (
    <div className="dc-list">
      {items.map(p => (
        <article className={`dc-post${p.pinned ? ' is-pinned' : ''}${p.status === 'reported' ? ' is-reported' : ''}${p.status === 'hidden' ? ' is-hidden' : ''}`} key={p._id}>
          {p.pinned && <div className="dc-pin-flag"><Icon name="star" size={13} /> Pinned</div>}
          <header className="dc-post-head">
            <Avatar name={p.authorName} image={p.authorImage} staff={p.authorType === 'admin'} />
            <div className="dc-post-who">
              <div className="dc-post-name">
                {p.authorName}
                {p.authorType === 'admin' && <span className="dc-staff">Staff</span>}
              </div>
              <div className="dc-post-meta">
                <span title={fmtDateTime(p.createdAt)}>{relTime(p.createdAt)}</span>
                <span className="dc-dot" /><span>{p.status}</span>
                {p.reportCount > 0 && <><span className="dc-dot" /><span style={{ color: 'var(--danger)' }}>{p.reportCount} reports</span></>}
              </div>
            </div>
            <RowMenu title="Post actions" items={modItems(p, moderate)} />
          </header>
          <h3 className="dc-post-title">{p.title}</h3>
          {p.body && <p className="dc-post-body">{p.body}</p>}
          <ReactionSummary reactions={p.reactions} />
          {showPin && !p.pinned && <div className="dc-composer-hint" style={{ marginTop: 6 }}>Tip: use ⋮ to pin this topic as an announcement.</div>}
        </article>
      ))}
    </div>
  );
}
