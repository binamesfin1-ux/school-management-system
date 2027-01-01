import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import Modal from '../../components/ui/Modal';
import '../pages.css';
import '../learning.css';

const CATEGORIES = ['#books', '#videos', '#audios', '#documents', '#others'];
const GRADES = Array.from({ length: 12 }, (_, i) => i + 1);
const EMPTY_FORM = { title: '', description: '', sourceName: '', subjectId: '', gradeLevel: '' };

const TYPE_META = {
  book: { glyph: '📖' },
  video: { glyph: '🎬' },
  audio: { glyph: '🎧' },
  document: { glyph: '📄' },
  others: { glyph: '📁' }
};
const fileGlyph = (t) => (TYPE_META[t] || TYPE_META.others).glyph;

const statusTagClass = (status) =>
  status === 'approved' ? 'tag tag-green' : status === 'rejected' ? 'tag tag-red' : 'tag tag-amber';

export default function LearningResources() {
  useAuth();
  const [tab, setTab] = useState('library');
  const [resources, setResources] = useState([]);
  const [pending, setPending] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [chosenFile, setChosenFile] = useState(null);
  const [thumbFile, setThumbFile] = useState(null);
  const [formMsg, setFormMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [catFilter, setCatFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [search, setSearch] = useState('');

  const loadLibrary = () => {
    api.get('/admin/learning/all')
      .then((res) => setResources(res.data.resources || []))
      .catch(() => {});
  };

  const loadPending = () => {
    api.get('/admin/learning/pending')
      .then((res) => setPending(res.data.resources || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadLibrary();
    loadPending();
    api.get('/admin/subjects').then((res) => setSubjects(res.data.subjects || [])).catch(() => {});
  }, []);

  const handleAction = async (id, action) => {
    setActionId(id);
    try {
      await api.post(`/admin/learning/${id}/${action}`);
      setPending((prev) => prev.filter((r) => r._id !== id));
      loadLibrary();
    } catch  {}
    setActionId(null);
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setChosenFile(null);
    setThumbFile(null);
    setFormMsg('');
    setShowForm(true);
  };

  const openEdit = (r) => {
    setEditingId(r._id);
    setForm({
      title: r.title || '',
      description: r.description || '',
      sourceName: r.source || '',
      subjectId: r.subjectId ? String(r.subjectId) : '',
      gradeLevel: r.gradeLevel ? String(r.gradeLevel) : ''
    });
    setChosenFile(null);
    setThumbFile(null);
    setFormMsg('');
    setShowForm(true);
  };

  const submitForm = async () => {
    if (!form.title.trim()) return;
    if (!editingId && !chosenFile) { setFormMsg('Please choose a file to share.'); return; }
    setSaving(true);
    setFormMsg('');
    try {
      const fd = new FormData();
      if (chosenFile) fd.append('file', chosenFile);
      if (thumbFile) fd.append('thumbnail', thumbFile);
      fd.append('title', form.title);
      fd.append('description', form.description);
      fd.append('source', form.sourceName);
      // Always sent so the field can also be cleared to "not specified".
      fd.append('subjectId', form.subjectId);
      fd.append('gradeLevel', form.gradeLevel);
      const config = { headers: { 'Content-Type': 'multipart/form-data' } };
      if (editingId) {
        await api.put(`/admin/learning/${editingId}`, fd, config);
      } else {
        await api.post('/admin/learning', fd, config);
      }
      setShowForm(false);
      loadLibrary();
    } catch (e) {
      setFormMsg(e.response?.data?.error || 'Failed to save resource.');
    }
    setSaving(false);
  };

  const deleteResource = async (id) => {
    if (!window.confirm('Delete this resource? This cannot be undone.')) return;
    try {
      await api.delete(`/admin/learning/${id}`);
      setResources((prev) => prev.filter((r) => r._id !== id));
    } catch  {}
  };

  const typeColor = (fileType) => {
    if (fileType === 'book') return 'tag tag-blue';
    if (fileType === 'video') return 'tag tag-amber';
    if (fileType === 'audio') return 'tag tag-green';
    return 'tag';
  };

  const matchesFilters = (r) => {
    if (catFilter !== 'all' && r.category !== catFilter) return false;
    if (subjectFilter !== 'all' && String(r.subjectId || '') !== subjectFilter) return false;
    if (gradeFilter !== 'all' && String(r.gradeLevel || '') !== gradeFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${r.title || ''} ${r.description || ''} ${r.source || ''} ${r.subjectName || ''} ${r.uploaderName || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const filtered = resources.filter(matchesFilters);
  const approvedCount = resources.filter((r) => r.status === 'approved').length;
  const subjectCount = new Set(resources.map((r) => r.subjectId).filter(Boolean)).size;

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

  return (
    <div className="page fade-in">
      <header className="lr-hero">
        <div className="lr-hero-row">
          <div>
            <div className="page-kicker"><Icon name="layers" size={13} /> Resource library</div>
            <h1 className="lr-hero-title">Learning Resources</h1>
            <p className="lr-hero-sub">
              Curate books, videos and documents for every grade, publish them to students and review
              what they share back.
            </p>
          </div>
          <div className="lr-hero-actions">
            <button className="btn btn-primary" onClick={openCreate}><Icon name="plus" size={16} /> Share Resource</button>
          </div>
        </div>
      </header>

      <div className="lr-stats">
        <div className="lr-stat" style={{ '--stat-accent': 'var(--primary)' }}>
          <span className="lr-stat-icon"><Icon name="layers" size={19} /></span>
          <div>
            <div className="lr-stat-value">{resources.length}</div>
            <div className="lr-stat-label">Resources in library</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--accent)' }}>
          <span className="lr-stat-icon"><Icon name="checkCircle" size={19} /></span>
          <div>
            <div className="lr-stat-value">{approvedCount}</div>
            <div className="lr-stat-label">Published</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--amber)' }}>
          <span className="lr-stat-icon"><Icon name="clock" size={19} /></span>
          <div>
            <div className="lr-stat-value">{pending.length}</div>
            <div className="lr-stat-label">Awaiting review</div>
          </div>
        </div>
        <div className="lr-stat" style={{ '--stat-accent': 'var(--secondary)' }}>
          <span className="lr-stat-icon"><Icon name="book" size={19} /></span>
          <div>
            <div className="lr-stat-value">{subjectCount}</div>
            <div className="lr-stat-label">Subjects covered</div>
          </div>
        </div>
      </div>

      <div className="lr-toolbar">
        <div className="lr-seg" role="tablist">
          <button role="tab" aria-selected={tab === 'library'} className={`lr-seg-btn ${tab === 'library' ? 'is-active' : ''}`} onClick={() => setTab('library')}>
            <Icon name="layers" size={15} /> Library
          </button>
          <button role="tab" aria-selected={tab === 'pending'} className={`lr-seg-btn ${tab === 'pending' ? 'is-active' : ''}`} onClick={() => setTab('pending')}>
            <Icon name="inbox" size={15} /> Review Requests
            {pending.length > 0 && <span className="lr-count">{pending.length}</span>}
          </button>
        </div>
      </div>

      {tab === 'library' && (
        <>
          <div className="lr-toolbar">
            <div className="lr-seg">
              {CATEGORIES.map((cat) => (
                <button key={cat} className={`lr-seg-btn ${catFilter === cat ? 'is-active' : ''}`} onClick={() => setCatFilter(catFilter === cat ? 'all' : cat)}>
                  {cat.replace('#', '')}
                </button>
              ))}
            </div>
          </div>

          <div className="lr-toolbar">
            <label className="lr-search">
              <Icon name="search" size={16} className="lr-search-icon" />
              <input type="search" placeholder="Search title, source or keyword…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <select value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} style={{ maxWidth: 220 }}>
              <option value="all">All subjects</option>
              {subjects.map((s) => <option key={s._id} value={s._id}>{s.name}{s.gradeLevel ? ` (Grade ${s.gradeLevel})` : ''}</option>)}
            </select>
            <select value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)} style={{ maxWidth: 160 }}>
              <option value="all">All grades</option>
              {GRADES.map((g) => <option key={g} value={String(g)}>Grade {g}</option>)}
            </select>
          </div>

          {filtered.length === 0 ? (
            <div className="lr-empty">
              <span className="lr-empty-ico"><Icon name="layers" size={26} /></span>
              <div className="lr-empty-title">Nothing here yet</div>
              <div className="lr-empty-hint">No resources match these filters. Share one to publish it for students.</div>
            </div>
          ) : (
            <div className="lr-grid">
              {filtered.map((r) => (
                <article key={r._id} className="lr-card">
                  <div className="lr-cover">
                    {r.thumbnailPath
                      ? <img src={assetUrl(r.thumbnailPath)} alt="" loading="lazy" />
                      : <span className="lr-cover-glyph">{fileGlyph(r.fileType)}</span>}
                    <div className="lr-cover-badges">
                      <span className="tag tag-dark" style={{ background: 'rgba(2,6,23,.62)', color: '#fff', backdropFilter: 'blur(6px)' }}>{r.fileType || 'file'}</span>
                      {r.gradeLevel && <span className="tag tag-dark" style={{ background: 'rgba(2,6,23,.62)', color: '#fff', backdropFilter: 'blur(6px)' }}>Grade {r.gradeLevel}</span>}
                    </div>
                    <span className={`lr-cover-tag ${statusTagClass(r.status)}`}>{r.status}</span>
                  </div>
                  <div className="lr-card-body">
                    <h3 className="lr-card-title">{r.title}</h3>
                    {r.description && <p className="lr-card-desc">{r.description}</p>}
                    <div className="lr-meta">
                      {r.subjectName && <span className="tag tag-blue">{r.subjectName}</span>}
                      {r.source && <span className="tag tag-amber" title="Source">{r.source}</span>}
                      {r.uploaderName && <span className="tag tag-gray">by {r.uploaderName}</span>}
                    </div>
                    <div className="lr-foot">
                      {r.filePath && (
                        <button className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={() => window.open(assetUrl(r.filePath), '_blank', 'noopener')}>
                          <Icon name="eye" size={15} /> Open
                        </button>
                      )}
                      <RowMenu
                        title="Resource actions"
                        items={[
                          { label: 'Edit', key: 'edit', onClick: () => openEdit(r) },
                          { label: 'Delete', key: 'delete', danger: true, onClick: () => deleteResource(r._id) }
                        ]}
                      />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'pending' && (
        <div className="lr-panel">
          <div className="lr-panel-head">
            <Icon name="inbox" size={18} />
            <div>
              <h3>Awaiting review</h3>
              <div className="lr-sub">{pending.length} submission{pending.length === 1 ? '' : 's'} from students</div>
            </div>
          </div>
          {pending.length === 0 ? (
            <div className="lr-empty" style={{ border: 0 }}>
              <span className="lr-empty-ico"><Icon name="checkCircle" size={26} /></span>
              <div className="lr-empty-title">All caught up</div>
              <div className="lr-empty-hint">No student submissions waiting for review.</div>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Uploader</th>
                    <th>Type</th>
                    <th>Subject</th>
                    <th>Grade</th>
                    <th>Source</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pending.map((r) => (
                    <tr key={r._id}>
                      <td>{r.title}</td>
                      <td>{r.uploaderName}</td>
                      <td><span className={typeColor(r.fileType)}>{r.fileType}</span></td>
                      <td>{r.subjectName || '—'}</td>
                      <td>{r.gradeLevel ? `Grade ${r.gradeLevel}` : '—'}</td>
                      <td style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.source || '—'}</td>
                      <td>
                        <RowMenu items={[
                          ...(r.filePath ? [{ label: 'Open', onClick: () => window.open(assetUrl(r.filePath), '_blank', 'noopener') }] : []),
                          { label: 'Approve', onClick: () => handleAction(r._id, 'approve'), disabled: actionId === r._id },
                          { label: 'Reject', danger: true, onClick: () => handleAction(r._id, 'reject'), disabled: actionId === r._id },
                        ]} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <Modal
        open={showForm}
        onClose={() => setShowForm(false)}
        title={editingId ? 'Edit Resource' : 'Share a Resource'}
        maxWidth={460}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="lb">Title *</label>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </div>
          <div>
            <label className="lb">Source (name of the source)</label>
            <input value={form.sourceName} onChange={(e) => setForm({ ...form, sourceName: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <div style={{ flex: 1 }}>
              <label className="lb">Subject</label>
              <select value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Not specified</option>
                {subjects.map((s) => <option key={s._id} value={s._id}>{s.name}{s.gradeLevel ? ` (Grade ${s.gradeLevel})` : ''}</option>)}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label className="lb">Grade level</label>
              <select value={form.gradeLevel} onChange={(e) => setForm({ ...form, gradeLevel: e.target.value })}>
                <option value="">Not specified</option>
                {GRADES.map((g) => <option key={g} value={String(g)}>Grade {g}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="lb">File {editingId ? '(optional — replaces the current file)' : '*'}</label>
            <input type="file" onChange={(e) => setChosenFile(e.target.files[0] || null)} style={{ padding: 8 }} />
            {chosenFile && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>{chosenFile.name} • {(chosenFile.size / 1024 / 1024).toFixed(2)} MB</div>}
          </div>
          <div>
            <label className="lb">Thumbnail / Cover (optional)</label>
            <input type="file" accept="image/*" onChange={(e) => setThumbFile(e.target.files[0] || null)} style={{ padding: 8 }} />
            {thumbFile && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>{thumbFile.name}</div>}
          </div>
          <textarea placeholder="Description (optional)" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3} />
          <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Directors &amp; teachers publish instantly. Students must be approved by a director.</p>
          {formMsg && <div className="error-text">{formMsg}</div>}
          <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>Cancel</button>
            <button className="btn btn-primary btn-sm" onClick={submitForm} disabled={saving || !form.title.trim()}>
              {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Publish'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
