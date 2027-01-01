import { useEffect, useMemo, useRef, useState } from 'react';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';
import '../../components/premium.css';
import './adsPremium.css';

const STUDENT_ALL = 'all_students';
const TEACHER_ALL = 'all_teachers';
const STUDENT_KIND = (c) => c === STUDENT_ALL || c.startsWith('grade_');
const TEACHER_KIND = (c) => c === TEACHER_ALL || c === 'homeroom_teachers' || c === 'subject_teachers';

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function codeLabel(code) {
  if (!code) return '';
  if (code.startsWith('grade_')) return `Grade ${code.replace('grade_', '')}`;
  const labels = {
    [STUDENT_ALL]: 'All students',
    [TEACHER_ALL]: 'All teachers',
    homeroom_teachers: 'Homeroom teachers',
    subject_teachers: 'Subject teachers'
  };
  return labels[code] || code.replace(/_/g, ' ');
}

function Stat({ icon, tone, label, value, hint }) {
  return (
    <div className={`pm-stat pm-tone-${tone || 'blue'}`}>
      <span className="pm-stat-icon"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        <span className="pm-stat-hint">{hint}</span>
      </div>
    </div>
  );
}

export default function Ads() {
  const [form, setForm] = useState({ title: '', content: '' });
  const [file, setFile] = useState(null);
  const [fileName, setFileName] = useState('');
  const [targets, setTargets] = useState([]);
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState('');
  const [created, setCreated] = useState(null);
  const [ads, setAds] = useState([]);
  const [adsLoading, setAdsLoading] = useState(true);
  const [adsMsg, setAdsMsg] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [grades, setGrades] = useState([]);
  const [notices, setNotices] = useState([]);
  const [noticesLoading, setNoticesLoading] = useState(true);
  const [noticeMsg, setNoticeMsg] = useState('');
  const [drafts, setDrafts] = useState({});
  const [replying, setReplying] = useState('');
  const fileInputRef = useRef(null);

  useEffect(() => {
    api.get('/admin/platform-announcements')
      .then(r => setNotices(r.data.announcements || []))
      .catch(() => {})
      .finally(() => setNoticesLoading(false));
  }, []);

  useEffect(() => {
    api.get('/admin/ads')
      .then(r => setAds(r.data.ads || []))
      .catch(() => {})
      .finally(() => setAdsLoading(false));
  }, []);

  useEffect(() => {
    api.get('/admin/students')
      .then(r => {
        const list = r.data.students || r.data || [];
        const gs = [...new Set(list.map(s => s.grade).filter(g => g != null && g !== ''))].sort((a, b) => a - b);
        setGrades(gs);
      })
      .catch(() => {});
  }, []);

  const studentOptions = useMemo(() => [
    { code: STUDENT_ALL, label: 'All students', hint: 'Every grade', kind: 'student' },
    ...grades.map(g => ({ code: `grade_${g}`, label: `Grade ${g}`, hint: 'Students in this grade', kind: 'student' }))
  ], [grades]);

  const teacherOptions = useMemo(() => [
    { code: TEACHER_ALL, label: 'All teachers', hint: 'Whole teaching staff', kind: 'teacher' },
    { code: 'homeroom_teachers', label: 'Homeroom teachers', hint: 'Teachers with a homeroom', kind: 'teacher' },
    { code: 'subject_teachers', label: 'Subject teachers', hint: 'Teachers by subject', kind: 'teacher' }
  ], []);

  const sendReply = async (id) => {
    const body = (drafts[id] || '').trim();
    if (!body) return;
    setReplying(id);
    setNoticeMsg('');
    try {
      const res = await api.post(`/admin/platform-announcements/${id}/reply`, { body });
      setNotices(prev => prev.map(n => (n._id === id ? { ...n, replies: res.data.replies || n.replies } : n)));
      setDrafts(prev => ({ ...prev, [id]: '' }));
      setNoticeMsg('Reply sent to the platform owner.');
    } catch (err) {
      setNoticeMsg(err.response?.data?.error || 'Could not send that reply.');
    }
    setReplying('');
  };

  const handleFile = (e) => {
    const f = e.target.files[0];
    setFile(f);
    setFileName(f ? f.name : '');
  };

  const clearFile = () => {
    setFile(null);
    setFileName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const toggleTarget = (code, kind) => {
    setTargets(prev => {
      const wasSelected = prev.includes(code);
      let next = wasSelected ? prev.filter(c => c !== code) : [...prev, code];
      if (!wasSelected) {
        if (code === STUDENT_ALL) {
          next = next.filter(c => !STUDENT_KIND(c) || c === STUDENT_ALL);
        } else if (kind === 'student') {
          next = next.filter(c => c !== STUDENT_ALL);
        }
        if (code === TEACHER_ALL) {
          next = next.filter(c => !TEACHER_KIND(c) || c === TEACHER_ALL);
        } else if (kind === 'teacher') {
          next = next.filter(c => c !== TEACHER_ALL);
        }
      }
      return next;
    });
  };

  const clearKind = (kind) => {
    setTargets(prev => prev.filter(code => (kind === 'student' ? !STUDENT_KIND(code) : !TEACHER_KIND(code))));
  };

  const submit = async (e) => {
    e.preventDefault();
    setSending(true);
    setMsg('');
    const outgoingFile = file;
    const fd = new FormData();
    fd.append('title', form.title);
    fd.append('content', form.content);
    if (outgoingFile) fd.append('file', outgoingFile, outgoingFile.name);
    fd.append('targets', JSON.stringify(targets));
    try {
      const res = await api.post('/admin/ads', fd);
      const n = res.data.notification;
      if (outgoingFile && !n.filePath) {
        if (n._id) await api.delete(`/admin/ads/${n._id}`).catch(() => {});
        throw new Error('The attachment did not upload, so the announcement was not kept. Please try again.');
      }
      const saved = { ...n, _id: n._id || Date.now(), createdAt: n.createdAt || new Date().toISOString() };
      setCreated(saved);
      setAds(prev => [saved, ...prev.filter(a => String(a._id) !== String(saved._id))]);
      setMsg('Announcement published.');
      setForm({ title: '', content: '' });
      setTargets([]);
      clearFile();
    } catch (err) {
      setMsg(err.response?.data?.error || err.message || 'Failed to create announcement.');
    }
    setSending(false);
  };

  const deleteAd = async (ad) => {
    const label = ad.title || 'this announcement';
    if (!window.confirm(`Delete "${label}"? It will be removed for every recipient.`)) return;
    setDeletingId(String(ad._id));
    setAdsMsg('');
    try {
      await api.delete(`/admin/ads/${ad._id}`);
      setAds(prev => prev.filter(a => String(a._id) !== String(ad._id)));
      if (String(created?._id) === String(ad._id)) setCreated(null);
      setAdsMsg('Announcement deleted.');
    } catch (err) {
      setAdsMsg(err.response?.data?.error || 'Could not delete that announcement.');
    }
    setDeletingId('');
  };

  const activeAudiences = targets.length ? targets : [STUDENT_ALL];
  const hasDraft = Boolean(form.title.trim() || form.content.trim() || fileName);
  const latest = created || ads[0] || null;
  const preview = hasDraft
    ? { title: form.title.trim(), content: form.content.trim(), fileName, filePath: '' }
    : latest
      ? { title: latest.title, content: latest.content, fileName: latest.fileName, filePath: latest.filePath }
      : null;
  const previewAudiences = hasDraft ? activeAudiences : (latest?.audiences?.length ? latest.audiences : activeAudiences);
  const unreadNotices = notices.filter(n => n.isRead === false).length;
  const previewFileUrl = preview?.filePath ? assetUrl(preview.filePath) : '';
  const imagePreview = preview?.filePath && /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(preview.filePath);
  const messageError = msg.toLowerCase().includes('failed');

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" />School communications</span>
          <h1 className="pm-title">Announcements</h1>
          <p className="pm-subtitle">
            Publish a clear message to the right students and teachers, attach the material they
            need, and keep every platform notice from the owner in one place.
          </p>
          <div className="pm-chips">
            <span className="pm-chip is-accent"><Icon name="megaphone" size={13} />{activeAudiences.length} audience group{activeAudiences.length === 1 ? '' : 's'}</span>
            <span className={`pm-chip ${unreadNotices ? 'is-warning' : 'is-ok'}`}>
              <Icon name={unreadNotices ? 'bell' : 'checkCircle'} size={13} />
              {unreadNotices ? `${unreadNotices} new platform notice${unreadNotices === 1 ? '' : 's'}` : 'Platform notices reviewed'}
            </span>
            {fileName && <span className="pm-chip"><Icon name="file" size={13} />Attachment ready</span>}
          </div>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Announcement summary">
        <Stat icon="megaphone" tone="blue" label="Audience groups" value={activeAudiences.length} hint={targets.length ? 'Selected below' : 'Defaults to all students'} />
        <Stat icon="bell" tone={unreadNotices ? 'amber' : 'green'} label="Platform notices" value={notices.length} hint={unreadNotices ? `${unreadNotices} unread` : 'All reviewed'} />
        <Stat icon="file" tone={fileName ? 'violet' : 'blue'} label="Attachment" value={fileName ? 'Ready' : 'None'} hint={fileName || 'Optional for any announcement'} />
        <Stat icon="checkCircle" tone={latest ? 'green' : 'violet'} label="Latest publication" value={latest ? 'Published' : 'Not yet'} hint={latest ? fmtDate(latest.createdAt) : 'Your first announcement is ready'} />
      </section>

      {msg && (
        <div className={`pm-alert ${messageError ? '' : 'is-success'}`} role="status">
          <Icon name={messageError ? 'alertCircle' : 'checkCircle'} size={17} />
          <span>{msg}</span>
        </div>
      )}

      <div className="pm-grid ratio-2-1 ads-layout">
        <section className="pm-panel ads-composer" aria-label="Create announcement">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">New broadcast</span>
              <h2 className="pm-panel-title">Create announcement</h2>
              <p className="pm-panel-sub">Write the message, choose who receives it and attach a file if needed.</p>
            </div>
            <span className="pm-badge blue"><Icon name="send" size={11} />Students &amp; staff</span>
          </div>

          <form onSubmit={submit} className="pm-form-card">
            <label className="pm-field">
              <span className="pm-field-label">Title</span>
              <input
                placeholder="e.g. Mid-term exam timetable published"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                maxLength={160}
                required
              />
            </label>

            <label className="pm-field">
              <span className="pm-field-label">Message</span>
              <textarea
                rows={5}
                placeholder="Write the announcement clearly. Include dates, rooms or action needed."
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
                maxLength={4000}
                required
              />
              <span className="pm-muted" style={{ textAlign: 'right' }}>{form.content.length}/4000</span>
            </label>

            <div className="ads-audience">
              <div className="ads-audience-head">
                <div>
                  <span className="pm-field-label">Audience</span>
                  <p className="pm-muted">Leave everything empty to send to all students.</p>
                </div>
                <span className="pm-badge">{activeAudiences.length} selected</span>
              </div>

              <div className="ads-target-group">
                <div className="ads-target-group-head">
                  <strong><Icon name="grad" size={14} />Students</strong>
                  <button type="button" className="pm-panel-link" onClick={() => clearKind('student')}>Clear</button>
                </div>
                <div className="ads-target-grid">
                  {studentOptions.map(opt => {
                    const selected = targets.includes(opt.code);
                    return (
                      <label key={opt.code} className={`ads-target${selected ? ' is-selected' : ''}`}>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleTarget(opt.code, opt.kind)}
                        />
                        <span className="ads-target-copy">
                          <strong>{opt.label}</strong>
                          <small>{opt.hint}</small>
                        </span>
                        <span className="ads-target-check"><Icon name="check" size={12} /></span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="ads-target-group">
                <div className="ads-target-group-head">
                  <strong><Icon name="users" size={14} />Teachers and staff</strong>
                  <button type="button" className="pm-panel-link" onClick={() => clearKind('teacher')}>Clear</button>
                </div>
                <div className="ads-target-grid">
                  {teacherOptions.map(opt => {
                    const selected = targets.includes(opt.code);
                    return (
                      <label key={opt.code} className={`ads-target${selected ? ' is-selected' : ''}`}>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleTarget(opt.code, opt.kind)}
                        />
                        <span className="ads-target-copy">
                          <strong>{opt.label}</strong>
                          <small>{opt.hint}</small>
                        </span>
                        <span className="ads-target-check"><Icon name="check" size={12} /></span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="pm-field">
              <span className="pm-field-label">Attachment</span>
              <input
                ref={fileInputRef}
                id="ads-file"
                type="file"
                accept=".jpg,.jpeg,.png,.gif,.webp,.mp4,.webm,.mov,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
                onChange={handleFile}
                style={{ display: 'none' }}
              />
              {fileName ? (
                <div className="ads-file">
                  <span className="ads-file-icon"><Icon name="file" size={17} /></span>
                  <div className="ads-file-copy">
                    <strong>{fileName}</strong>
                    <small>Ready to attach</small>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={clearFile} aria-label="Remove attachment">
                    <Icon name="x" size={13} /> Remove
                  </button>
                </div>
              ) : (
                <label htmlFor="ads-file" className="ads-file ads-file--empty">
                  <span className="ads-file-icon"><Icon name="upload" size={17} /></span>
                  <div className="ads-file-copy">
                    <strong>Choose a file</strong>
                    <small>Images, video, documents or a zip. Optional.</small>
                  </div>
                  <span className="btn btn-outline btn-sm">Browse</span>
                </label>
              )}
            </div>

            <div className="pm-form-actions">
              <button className="btn btn-primary" disabled={sending}>
                <Icon name="send" size={15} /> {sending ? 'Publishing...' : 'Publish announcement'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => { setForm({ title: '', content: '' }); setTargets([]); clearFile(); setMsg(''); }}
                disabled={sending}
              >
                Reset
              </button>
            </div>
          </form>
        </section>

        <aside className="pm-panel ads-preview-panel" aria-label="Announcement preview">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">{hasDraft ? 'Live preview' : latest ? 'Latest published' : 'Preview'}</span>
              <h2 className="pm-panel-title">{hasDraft ? 'How it will read' : latest ? 'Saved announcement' : 'Your preview'}</h2>
              <p className="pm-panel-sub">{hasDraft ? 'This is what recipients will see in their notifications.' : 'Start writing to preview the announcement.'}</p>
            </div>
            <span className="pm-badge blue"><Icon name="eye" size={11} />Preview</span>
          </div>

          {preview ? (
            <article className="ads-preview">
              <div className="ads-preview-top">
                <span className="ads-preview-icon"><Icon name={hasDraft ? 'megaphone' : 'checkCircle'} size={17} /></span>
                <div>
                  <div className="ads-preview-title">{preview.title || 'Announcement title'}</div>
                  <div className="pm-muted">{hasDraft ? 'Ready to publish' : fmtDate(latest?.createdAt)}</div>
                </div>
              </div>
              <p className="ads-preview-body">{preview.content || 'Your announcement message will appear here.'}</p>
              {preview.fileName && (
                <div className="ads-preview-file">
                  {imagePreview ? (
                    <a href={previewFileUrl} target="_blank" rel="noopener noreferrer">
                      <img src={previewFileUrl} alt={preview.fileName} />
                    </a>
                  ) : preview.filePath ? (
                    <a href={previewFileUrl} target="_blank" rel="noopener noreferrer">
                      <Icon name="file" size={14} />{preview.fileName}
                    </a>
                  ) : (
                    <span><Icon name="file" size={14} />{preview.fileName}</span>
                  )}
                </div>
              )}
              <div className="ads-preview-audience">
                {previewAudiences.map(code => (
                  <span className="pm-badge violet" key={code}>{codeLabel(code)}</span>
                ))}
              </div>
            </article>
          ) : (
            <div className="pm-empty">
              <span className="pm-empty-icon"><Icon name="eye" size={18} /></span>
              <div>
                <strong>Nothing to preview yet</strong>
                <p>Add a title or message and the recipient card will appear here.</p>
              </div>
            </div>
          )}

          {latest && (
            <div className="ads-preview-note">
              <Icon name="info" size={14} />
              <span>Published announcements stay here until you delete them. Deleting also removes them from recipient notifications.</span>
            </div>
          )}
        </aside>
      </div>

      <section className="pm-panel" aria-label="Published announcements">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Your history</span>
            <h2 className="pm-panel-title">Published announcements</h2>
            <p className="pm-panel-sub">Saved announcements stay here until you delete them. Deleting removes them from every recipient.</p>
          </div>
          <span className={`pm-count-pill ${ads.length ? 'has-items' : 'is-clear'}`}>
            {ads.length ? `${ads.length} saved` : 'None yet'}
          </span>
        </div>

        {adsMsg && (
          <div className={`pm-alert ${adsMsg.toLowerCase().includes('could not') ? '' : 'is-success'}`} style={{ marginBottom: 14 }} role="status">
            <Icon name={adsMsg.toLowerCase().includes('could not') ? 'alertCircle' : 'checkCircle'} size={16} />
            <span>{adsMsg}</span>
          </div>
        )}

        {adsLoading ? (
          <div className="pm-skeleton" style={{ height: 140 }} />
        ) : ads.length === 0 ? (
          <div className="pm-empty">
            <span className="pm-empty-icon"><Icon name="megaphone" size={18} /></span>
            <div>
              <strong>No announcements yet</strong>
              <p>Once you publish one it will stay in this list until you delete it.</p>
            </div>
          </div>
        ) : (
          <div className="ads-history-list">
            {ads.map(ad => (
              <article key={ad._id} className="ads-history">
                <div className="ads-history-main">
                  <span className="ads-history-icon"><Icon name="megaphone" size={16} /></span>
                  <div className="ads-history-copy">
                    <div className="ads-history-title">{ad.title || 'Untitled announcement'}</div>
                    <div className="ads-history-meta">
                      <span>{fmtDate(ad.createdAt)}</span>
                      {(ad.audiences && ad.audiences.length ? ad.audiences : [STUDENT_ALL]).map(code => (
                        <span className="pm-badge violet" key={code}>{codeLabel(code)}</span>
                      ))}
                      {!ad.createdBy && <span className="pm-badge amber">Legacy</span>}
                      {ad.fileName && (
                        ad.filePath ? (
                          <a className="ads-history-file" href={assetUrl(ad.filePath)} target="_blank" rel="noopener noreferrer">
                            <Icon name="file" size={12} />{ad.fileName}
                          </a>
                        ) : (
                          <span className="ads-history-file"><Icon name="file" size={12} />{ad.fileName}</span>
                        )
                      )}
                    </div>
                    <p className="ads-history-body">{ad.content}</p>
                  </div>
                </div>
                <div className="ads-history-actions">
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => deleteAd(ad)}
                    disabled={deletingId === String(ad._id)}
                  >
                    <Icon name="trash" size={13} /> {deletingId === String(ad._id) ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="pm-panel" aria-label="Platform owner notices">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">From the platform owner</span>
            <h2 className="pm-panel-title">Platform notices</h2>
            <p className="pm-panel-sub">Notices sent to your school. Replies go directly to the platform team.</p>
          </div>
          <span className={`pm-count-pill ${unreadNotices ? 'has-items' : 'is-clear'}`}>
            {unreadNotices ? `${unreadNotices} new` : 'All reviewed'}
          </span>
        </div>

        {noticeMsg && (
          <div className={`pm-alert ${noticeMsg.toLowerCase().includes('could not') ? '' : 'is-success'}`} style={{ marginBottom: 14 }} role="status">
            <Icon name={noticeMsg.toLowerCase().includes('could not') ? 'alertCircle' : 'checkCircle'} size={16} />
            <span>{noticeMsg}</span>
          </div>
        )}

        {noticesLoading ? (
          <div className="pm-skeleton" style={{ height: 160 }} />
        ) : notices.length === 0 ? (
          <div className="pm-empty">
            <span className="pm-empty-icon"><Icon name="megaphone" size={18} /></span>
            <div>
              <strong>No platform notices</strong>
              <p>Owner announcements for your school will appear here.</p>
            </div>
          </div>
        ) : (
          <div className="ads-notice-list">
            {notices.map(n => (
              <article key={n._id} className="ads-notice">
                <div className="ads-notice-head">
                  <div className="ads-notice-title-wrap">
                    <span className="ads-notice-icon"><Icon name={n.pinned ? 'pin' : 'megaphone'} size={16} /></span>
                    <div>
                      <div className="ads-notice-title">{n.title}</div>
                      <div className="pm-muted">{fmtDate(n.publishedAt || n.createdAt)}</div>
                    </div>
                  </div>
                  <div className="ads-notice-badges">
                    {n.pinned && <span className="pm-badge amber"><Icon name="pin" size={10} />Pinned</span>}
                    {n.isRead === false && <span className="pm-badge blue">New</span>}
                  </div>
                </div>

                {n.body && <p className="ads-notice-body">{n.body}</p>}

                {(n.replies || []).length > 0 && (
                  <div className="ads-replies">
                    {n.replies.map(r => (
                      <div key={r._id || `${r.createdAt}-${r.body}`} className="ads-reply">
                        <div className="ads-reply-meta">
                          <strong>{r.authorName}</strong>
                          {r.authorRole ? <span>{String(r.authorRole).replace(/_/g, ' ')}</span> : null}
                          <span>{fmtDate(r.createdAt)}</span>
                        </div>
                        <div className="ads-reply-body">{r.body}</div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="ads-reply-composer">
                  <textarea
                    rows={2}
                    placeholder="Reply to the platform owner..."
                    value={drafts[n._id] || ''}
                    onChange={(e) => setDrafts(d => ({ ...d, [n._id]: e.target.value }))}
                    aria-label={`Reply to ${n.title}`}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => sendReply(n._id)}
                    disabled={replying === n._id || !(drafts[n._id] || '').trim()}
                  >
                    <Icon name="send" size={13} /> {replying === n._id ? 'Sending...' : 'Reply'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
